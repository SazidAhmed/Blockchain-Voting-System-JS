const crypto = require("crypto");
const { pool } = require("../config/db");

// otp_codes table DDL lives in migrations/001_initial_schema.sql (M-08)

class OTPService {
  constructor() {
    this.OTP_LENGTH = 6;
    this.OTP_EXPIRY_MINUTES = 10;
    this.MAX_ATTEMPTS = 3;
    this.COOLDOWN_SECONDS = 60;
    this.VERIFIED_EXPIRY_MS = 15 * 60 * 1000;
    this.startCleanup();
  }

  generateOTP() {
    const min = Math.pow(10, this.OTP_LENGTH - 1);
    const max = Math.pow(10, this.OTP_LENGTH) - 1;
    const randomBytes = crypto.randomBytes(4);
    const randomNumber = randomBytes.readUInt32BE(0);
    const otp = min + (randomNumber % (max - min + 1));
    return otp.toString();
  }

  async createOTP(institutionId, email) {
    const normalizedId = institutionId.toUpperCase();
    const now = Date.now();

    const [existing] = await pool.query(
      "SELECT created_at, verified, verified_at FROM otp_codes WHERE institution_id = ?",
      [normalizedId],
    );
    // A completed verification must not be reset by someone else requesting
    // a new code for the same ID (that would block the real student)
    if (
      existing.length > 0 &&
      existing[0].verified &&
      now - existing[0].verified_at < this.VERIFIED_EXPIRY_MS
    ) {
      throw new Error(
        "This ID was just verified. Finish registration on that device, or try again in 15 minutes.",
      );
    }
    if (existing.length > 0) {
      const secondsSinceCreation = (now - existing[0].created_at) / 1000;
      if (secondsSinceCreation < this.COOLDOWN_SECONDS) {
        const waitSeconds = Math.ceil(
          this.COOLDOWN_SECONDS - secondsSinceCreation,
        );
        throw new Error(
          `Please wait ${waitSeconds} seconds before requesting a new code.`,
        );
      }
    }

    const code = this.generateOTP();

    await pool.query(
      `INSERT INTO otp_codes (institution_id, code, email, expires_at, created_at, attempts, verified)
       VALUES (?, ?, ?, ?, ?, 0, FALSE)
       ON DUPLICATE KEY UPDATE code = VALUES(code), email = VALUES(email),
         expires_at = VALUES(expires_at), created_at = VALUES(created_at),
         attempts = 0, verified = FALSE, verified_at = NULL,
         verification_token_hash = NULL`,
      [
        normalizedId,
        code,
        email,
        now + this.OTP_EXPIRY_MINUTES * 60 * 1000,
        now,
      ],
    );

    return {
      code,
      email,
      maskedEmail: this.maskEmail(email),
      expiresInMinutes: this.OTP_EXPIRY_MINUTES,
    };
  }

  async verifyOTP(institutionId, code) {
    const normalizedId = institutionId.toUpperCase();
    const [rows] = await pool.query(
      "SELECT code, expires_at, attempts, verified FROM otp_codes WHERE institution_id = ?",
      [normalizedId],
    );

    if (rows.length === 0) {
      return {
        valid: false,
        message: "No verification code found. Please request a new one.",
      };
    }

    const storedOTP = rows[0];

    if (Date.now() > storedOTP.expires_at) {
      await pool.query("DELETE FROM otp_codes WHERE institution_id = ?", [
        normalizedId,
      ]);
      return {
        valid: false,
        message: "Verification code has expired. Please request a new one.",
      };
    }

    if (storedOTP.verified) {
      return {
        valid: false,
        message: "This code was already used. Please request a new one.",
      };
    }

    // Consume one attempt atomically. A read-then-increment let concurrent
    // requests all see attempts = 0 and guess far more than MAX_ATTEMPTS.
    const [attempt] = await pool.query(
      "UPDATE otp_codes SET attempts = attempts + 1 WHERE institution_id = ? AND attempts < ? AND verified = FALSE",
      [normalizedId, this.MAX_ATTEMPTS],
    );
    if (attempt.affectedRows !== 1) {
      await pool.query("DELETE FROM otp_codes WHERE institution_id = ?", [
        normalizedId,
      ]);
      return {
        valid: false,
        message: "Too many failed attempts. Please request a new code.",
      };
    }

    const codeBuffer = Buffer.from(
      String(code).padStart(this.OTP_LENGTH, "0"),
    );
    const storedBuffer = Buffer.from(storedOTP.code);

    if (
      codeBuffer.length !== storedBuffer.length ||
      !crypto.timingSafeEqual(codeBuffer, storedBuffer)
    ) {
      const remaining = this.MAX_ATTEMPTS - storedOTP.attempts - 1;
      return {
        valid: false,
        message:
          remaining > 0
            ? `Invalid code. ${remaining} attempt(s) remaining.`
            : "Too many failed attempts. Please request a new code.",
      };
    }

    // Issue a single-use registration token bound to this verification;
    // /register must present it, so knowing the ID alone is not enough.
    const registrationToken = crypto.randomBytes(32).toString("hex");
    const [marked] = await pool.query(
      "UPDATE otp_codes SET verified = TRUE, verified_at = ?, verification_token_hash = ? WHERE institution_id = ? AND verified = FALSE",
      [Date.now(), this.hashToken(registrationToken), normalizedId],
    );
    if (marked.affectedRows !== 1) {
      return {
        valid: false,
        message: "This code was already used. Please request a new one.",
      };
    }

    return {
      valid: true,
      message: "Email verified successfully.",
      registrationToken,
    };
  }

  hashToken(token) {
    return crypto.createHash("sha256").update(String(token)).digest("hex");
  }

  // True when this ID has a recent verification whose token matches
  async isVerified(institutionId, registrationToken) {
    if (typeof registrationToken !== "string" || !registrationToken) return false;
    const normalizedId = institutionId.toUpperCase();
    const [rows] = await pool.query(
      "SELECT verified, verified_at, verification_token_hash FROM otp_codes WHERE institution_id = ?",
      [normalizedId],
    );

    if (rows.length === 0) return false;
    const row = rows[0];
    if (!row.verified || !row.verification_token_hash) return false;

    if (Date.now() - row.verified_at > this.VERIFIED_EXPIRY_MS) {
      await pool.query("DELETE FROM otp_codes WHERE institution_id = ?", [
        normalizedId,
      ]);
      return false;
    }

    const expected = Buffer.from(row.verification_token_hash);
    const actual = Buffer.from(this.hashToken(registrationToken));
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }

  // Atomically consume the verification. Returns true for exactly one caller.
  async consumeVerification(institutionId, registrationToken) {
    const normalizedId = institutionId.toUpperCase();
    const [result] = await pool.query(
      "DELETE FROM otp_codes WHERE institution_id = ? AND verified = TRUE AND verification_token_hash = ? AND verified_at > ?",
      [
        normalizedId,
        this.hashToken(registrationToken),
        Date.now() - this.VERIFIED_EXPIRY_MS,
      ],
    );
    return result.affectedRows === 1;
  }

  maskEmail(email) {
    const [local, domain] = email.split("@");
    if (local.length <= 2) {
      return `${local[0]}***@${domain}`;
    }
    return `${local[0]}${"*".repeat(Math.min(local.length - 2, 4))}${local.slice(-1)}@${domain}`;
  }

  cleanup() {
    pool
      .query("DELETE FROM otp_codes WHERE expires_at < ?", [Date.now()])
      .catch((err) => console.error("OTP cleanup error:", err.message));
  }

  startCleanup() {
    this._cleanupTimer = setInterval(() => this.cleanup(), 60 * 60 * 1000);
    this._cleanupTimer.unref?.();
  }

  shutdown() {
    if (this._cleanupTimer) clearInterval(this._cleanupTimer);
  }
}

module.exports = new OTPService();
