const express = require("express");
const router = express.Router();
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const axios = require("axios");
const { pool } = require("../config/db");
const {
  auth,
  isAdminRole,
  sessionCookieName,
  SUSPENDED_MESSAGE,
} = require("../middleware/auth");
const {
  registerLimiter,
  loginLimiter,
  otpLimiter,
  userCodeLimiter,
  changePasswordLimiter,
  resetCodeLimiter,
  resetLimiter,
  lookupLimiter,
} = require("../middleware/rateLimiter");
const {
  normalizeInstitutionId,
  maskEmail,
} = require("../utils/institutionId");
const {
  validateRegistration,
  validateLogin,
  validateChangePassword,
  validatePasswordReset,
} = require("../middleware/validation");
const { hashPassword, comparePassword } = require("../utils/password");
const tokenBlacklist = require("../utils/tokenBlacklist");

const AuditLogger = require("../utils/auditLogger");
const auditLogger = new AuditLogger(pool);
const otpService = require("../services/otpService");
const emailService = require("../services/emailService");
require("dotenv").config();

const INSTITUTION_API_URL =
  process.env.INSTITUTION_API_URL || "http://localhost:4000";
const INSTITUTION_API_KEY = process.env.INSTITUTION_API_KEY || "";

const INVALID_ID_MESSAGE =
  "Institution ID can only contain letters, numbers, hyphens, and underscores (3-50 characters).";

// Helper: look up a member in the institutional directory.
// `institutionId` must already be normalised by normalizeInstitutionId().
async function lookupInstitutionMember(institutionId) {
  if (!normalizeInstitutionId(institutionId)) return null;
  let response;
  try {
    response = await axios.get(
      `${INSTITUTION_API_URL}/api/lookup/${encodeURIComponent(institutionId)}`,
      {
        timeout: 5000,
        maxRedirects: 0,
        headers: INSTITUTION_API_KEY
          ? { "x-api-key": INSTITUTION_API_KEY }
          : {},
      },
    );
  } catch (err) {
    if (err.response && err.response.status === 404) return null;
    throw new Error(
      "Institutional directory is currently unavailable. Please try again later.",
    );
  }

  // Only accept the expected record shape for the requested ID
  const m = response.data;
  if (
    !m ||
    typeof m !== "object" ||
    typeof m.fullName !== "string" ||
    typeof m.email !== "string" ||
    typeof m.role !== "string" ||
    String(m.institutionId || "").toUpperCase() !== institutionId
  ) {
    throw new Error(
      "Institutional directory returned an unexpected response. Please try again later.",
    );
  }
  return m;
}

// @route   GET /api/users/institution-lookup/:institutionId
// @desc    Look up a member in the institutional directory (proxy)
// @access  Public — returns only what the registration form displays,
//          with the email masked
router.get("/institution-lookup/:institutionId", lookupLimiter, async (req, res) => {
  const institutionId = normalizeInstitutionId(req.params.institutionId);
  if (!institutionId) {
    return res.status(400).json({ message: INVALID_ID_MESSAGE });
  }
  try {
    const member = await lookupInstitutionMember(institutionId);
    if (!member) {
      return res.status(404).json({
        message:
          "Institution ID not found. Please check your ID and try again.",
      });
    }
    res.json({
      institutionId,
      fullName: member.fullName,
      email: maskEmail(member.email),
      role: member.role,
      department: member.department || "",
      year: member.year || "",
      isVoter: !!member.isVoter,
    });
  } catch (err) {
    res.status(503).json({ message: err.message });
  }
});

// @route   POST /api/users/send-otp
// @desc    Send OTP verification code to member's institutional email
// @access  Public
router.post("/send-otp", otpLimiter, async (req, res) => {
  try {
    const institutionId = normalizeInstitutionId(req.body.institutionId);

    if (!institutionId) {
      return res.status(400).json({ message: INVALID_ID_MESSAGE });
    }

    // Look up the member in the institutional directory
    let member;
    try {
      member = await lookupInstitutionMember(institutionId);
    } catch (err) {
      return res.status(503).json({ message: err.message });
    }

    if (!member) {
      return res.status(404).json({ message: "Institution ID not found." });
    }

    // Check if already registered as a voter
    const [existingUsers] = await pool.query(
      "SELECT id FROM users WHERE institution_id = ?",
      [institutionId],
    );
    if (existingUsers.length > 0) {
      return res.status(400).json({
        message: "This ID is already registered. Please login instead.",
      });
    }

    // Generate OTP
    let otpData;
    try {
      otpData = await otpService.createOTP(institutionId, member.email);
    } catch (err) {
      return res.status(429).json({ message: err.message });
    }

    // Send OTP via email
    await emailService.sendOTPEmail(
      member.email,
      otpData.code,
      member.fullName,
      institutionId,
    );

    console.log(
      `📧 OTP sent to ${otpData.maskedEmail} for ${institutionId}`,
    );

    res.json({
      message: "Verification code sent to your institutional email.",
      maskedEmail: otpData.maskedEmail,
      expiresInMinutes: otpData.expiresInMinutes,
    });
  } catch (err) {
    console.error("OTP send error:", err);
    res
      .status(500)
      .json({ message: "Failed to send verification code. Please try again." });
  }
});

// @route   POST /api/users/verify-otp
// @desc    Verify OTP code entered by user
// @access  Public
router.post("/verify-otp", otpLimiter, async (req, res) => {
  try {
    const institutionId = normalizeInstitutionId(req.body.institutionId);
    const code = req.body.code;

    if (!institutionId || !code) {
      return res.status(400).json({
        message: "Institution ID and verification code are required.",
      });
    }

    // A registered voter's new-device code lives under the same ID: guesses
    // here must not be able to use it up
    const [existingUsers] = await pool.query(
      "SELECT id FROM users WHERE institution_id = ?",
      [institutionId],
    );
    if (existingUsers.length > 0) {
      return res.status(400).json({
        message: "This ID is already registered. Please login instead.",
      });
    }

    const result = await otpService.verifyOTP(institutionId, code);

    if (!result.valid) {
      return res.status(400).json({ message: result.message });
    }

    // Single-use token that must accompany /register from this client
    res.json({
      message: result.message,
      verified: true,
      registrationToken: result.registrationToken,
    });
  } catch (err) {
    console.error("OTP verify error:", err);
    res.status(500).json({ message: "Verification failed. Please try again." });
  }
});

// @route   POST /api/users/register
// @desc    Register a new user (requires verified OTP)
// @access  Public
router.post(
  "/register",
  registerLimiter,
  validateRegistration,
  async (req, res) => {
    try {
      const { password, publicKey } = req.body;
      const institutionId = normalizeInstitutionId(req.body.institutionId);
      if (!institutionId) {
        return res.status(400).json({ message: INVALID_ID_MESSAGE });
      }

      // ✅ Verify that email OTP was completed for this institution ID BY THIS
      // CLIENT: the registration token from /verify-otp is required
      const { registrationToken } = req.body;
      if (!(await otpService.isVerified(institutionId, registrationToken))) {
        return res.status(403).json({
          message:
            "Email verification required. Please verify your email before registering.",
          requiresOTP: true,
        });
      }

      // Verify institution ID against the institutional directory
      let member;
      try {
        member = await lookupInstitutionMember(institutionId);
      } catch (err) {
        return res.status(503).json({ message: err.message });
      }

      if (!member) {
        return res.status(400).json({
          message:
            "Institution ID not found in the university directory. Please verify your ID.",
        });
      }

      // Use details from institutional directory (not user-supplied)
      const username = member.fullName;
      const email = member.email;
      const role = member.role;

      // Check if user already exists
      const [existingUsers] = await pool.query(
        "SELECT id FROM users WHERE institution_id = ? OR email = ?",
        [institutionId, email],
      );

      if (existingUsers.length > 0) {
        return res.status(400).json({ message: "User already exists" });
      }

      // Hash password
      const hashedPassword = await hashPassword(password);

      // Require client-side key generation
      if (!publicKey) {
        return res.status(400).json({
          message:
            "Client-side key generation required. Please generate keys in your browser.",
        });
      }

      const userPublicKey = publicKey;

      // Consume the verification atomically: exactly one request can use it
      if (!(await otpService.consumeVerification(institutionId, registrationToken))) {
        return res.status(403).json({
          message:
            "Email verification is no longer valid. Please verify your email again.",
          requiresOTP: true,
        });
      }

      // Insert user into database
      const [result] = await pool.query(
        "INSERT INTO users (institution_id, username, password, role, email, public_key) VALUES (?, ?, ?, ?, ?, ?)",
        [institutionId, username, hashedPassword, role, email, userPublicKey],
      );

      const userId = result.insertId;

      // Auto-register user for all active and pending elections
      let electionsRegisteredCount = 0;
      let regError;
      try {
        const [activeElections] = await pool.query(
          "SELECT id FROM elections WHERE status IN ('active', 'pending')",
        );

        if (activeElections.length > 0) {
          // M-19: single multi-row INSERT instead of N round-trips
          const values = activeElections.map((election) => {
            const registrationToken = crypto.randomBytes(32).toString("hex");
            return [userId, election.id, registrationToken, "registered"];
          });
          await pool.query(
            "INSERT INTO voter_registrations (user_id, election_id, registration_token, status) VALUES ?",
            [values],
          );
          electionsRegisteredCount = activeElections.length;
          console.log(
            `✅ Auto-registered user ${institutionId} for ${electionsRegisteredCount} election(s)`,
          );
        }
      } catch (e) {
        regError = e;
        console.error(
          "Warning: Failed to auto-register user for elections:",
          e,
        );
      }

      const response = {
        user: {
          id: userId,
          institutionId,
          username,
          role,
          email,
          publicKey: userPublicKey,
        },
        electionsRegistered: electionsRegisteredCount,
        ...(regError ? { registrationWarning: regError.message } : {}),
      };

      // Log successful registration
      await auditLogger.logUserRegistration(
        userId,
        institutionId,
        true,
        {
          username,
          role,
          email,
          keysGeneratedBy: "client",
          electionsAutoRegistered: electionsRegisteredCount,
        },
        req,
      );

      // Mark this institution member as a registered voter in the directory
      try {
        const institutionApiKey = process.env.INSTITUTION_API_KEY;
        const patchHeaders = { timeout: 3000 };
        if (institutionApiKey) {
          patchHeaders.headers = { "x-api-key": institutionApiKey };
        }
        await axios.patch(
          `${INSTITUTION_API_URL}/api/members/${encodeURIComponent(institutionId)}/voter`,
          { is_voter: true },
          patchHeaders,
        );
      } catch (markErr) {
        // Non-fatal — registration still succeeds
        console.warn(
          "Warning: Could not mark institution member as voter:",
          markErr.message,
        );
      }

      res.status(201).json(response);
    } catch (err) {
      console.error(err);

      // Log failed registration
      await auditLogger.logUserRegistration(
        null,
        req.body.institutionId,
        false,
        {
          error: err.message,
          errorType: err.code || "UNKNOWN",
        },
        req,
      );

      res.status(500).json({ message: "Server error" });
    }
  },
);

// @route   POST /api/users/login
// @desc    Authenticate user & get token
// @access  Public
router.post("/login", loginLimiter, validateLogin, async (req, res) => {
  try {
    const { password } = req.body;
    // Only the canonical spelling may reach the password check: MySQL treats
    // "É" and "E" as equal, so accent variants of one ID would otherwise each
    // get their own per-account attempt budget
    const institutionId = normalizeInstitutionId(req.body.institutionId);
    if (!institutionId) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    // Check if user exists
    const [users] = await pool.query(
      "SELECT id, institution_id, username, role, email, password, public_key, registration_status FROM users WHERE institution_id = ?",
      [institutionId],
    );

    if (users.length === 0) {
      // Log failed login attempt
      await auditLogger.logUserLogin(
        null,
        institutionId,
        false,
        { reason: "User not found" },
        req,
      );
      return res.status(400).json({ message: "Invalid credentials" });
    }

    const user = users[0];

    // Validate password
    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) {
      // Log failed login attempt
      await auditLogger.logUserLogin(
        user.id,
        institutionId,
        false,
        { reason: "Invalid password" },
        req,
      );
      return res.status(400).json({ message: "Invalid credentials" });
    }

    // Role-based login filtering
    const { loginType } = req.body;
    if (
      loginType === "voter" &&
      (user.role === "admin" || user.role === "board_member")
    ) {
      return res.status(400).json({ message: "Invalid credentials" });
    }
    if (
      loginType === "admin" &&
      user.role !== "admin" &&
      user.role !== "board_member"
    ) {
      return res.status(400).json({ message: "Invalid credentials" });
    }

    // Only after the password was right, so strangers learn nothing
    if (user.registration_status === "suspended") {
      await auditLogger.logUserLogin(
        user.id,
        institutionId,
        false,
        { reason: "Account suspended" },
        req,
      );
      return res
        .status(403)
        .json({ message: SUSPENDED_MESSAGE, code: "ACCOUNT_SUSPENDED" });
    }

    // Create JWT token
    const token = jwt.sign(
      {
        id: user.id,
        role: user.role,
        institutionId: user.institution_id,
        jti: crypto.randomUUID(),
      },
      process.env.JWT_SECRET,
      { algorithm: "HS256", expiresIn: "1h" },
    );

    // Set httpOnly cookie with lax sameSite for better compatibility
    // Use different cookie names for admin vs voter to prevent session conflicts
    const cookieName = isAdminRole(user.role) ? "admin_token" : "voter_token";

    res.cookie(cookieName, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax", // Changed from "strict" to "lax" for better navigation support
      maxAge: 3600000, // 1 hour in milliseconds
    });

    // Log successful login
    await auditLogger.logUserLogin(
      user.id,
      institutionId,
      true,
      { username: user.username, role: user.role },
      req,
    );

    res.json({
      success: true,
      user: {
        id: user.id,
        institutionId: user.institution_id,
        username: user.username,
        role: user.role,
        email: user.email,
        publicKey: user.public_key,
      },
    });
  } catch (err) {
    console.error("Login error:", err);

    // Log failed login
    await auditLogger.logUserLogin(
      null,
      req.body.institutionId,
      false,
      {
        error: err.message,
        errorType: err.code || "UNKNOWN",
      },
      req,
    );

    const isDev = process.env.NODE_ENV !== "production";
    res.status(500).json({
      message: isDev
        ? `Server error: ${err.message}`
        : "Server error. Please try again later.",
      ...(isDev && { code: err.code, type: err.name }),
    });
  }
});

// @route   GET /api/users/me
// @desc    Get current user
// @access  Private
router.get("/me", auth, async (req, res) => {
  try {
    const [users] = await pool.query(
      "SELECT id, institution_id, username, role, email, public_key, created_at FROM users WHERE id = ?",
      [req.user.id],
    );

    if (users.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }

    const user = users[0];
    res.json({
      id: user.id,
      institutionId: user.institution_id,
      username: user.username,
      role: user.role,
      email: user.email,
      publicKey: user.public_key,
      createdAt: user.created_at,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

function isP256PublicKey(base64Spki) {
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(String(base64Spki), "base64"),
      format: "der",
      type: "spki",
    });
    return (
      key.asymmetricKeyType === "ec" &&
      key.asymmetricKeyDetails?.namedCurve === "prime256v1"
    );
  } catch {
    return false;
  }
}

// @route   POST /api/users/me/signing-key/code
// @desc    Email a code to the logged-in voter, needed to replace the
//          signing key (new device, or browser storage was cleared)
// @access  Private
router.post("/me/signing-key/code", auth, userCodeLimiter, async (req, res) => {
  try {
    const [users] = await pool.query(
      "SELECT institution_id, username, email FROM users WHERE id = ?",
      [req.user.id],
    );
    if (users.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }
    const user = users[0];

    let otpData;
    try {
      otpData = await otpService.createOTP(user.institution_id, user.email);
    } catch (err) {
      return res.status(429).json({ message: err.message });
    }
    await emailService.sendOTPEmail(
      user.email,
      otpData.code,
      user.username,
      user.institution_id,
    );

    res.json({
      message: "Verification code sent to your institutional email.",
      maskedEmail: otpData.maskedEmail,
      expiresInMinutes: otpData.expiresInMinutes,
    });
  } catch (err) {
    console.error("Signing key code error:", err.message);
    res
      .status(500)
      .json({ message: "Failed to send verification code. Please try again." });
  }
});

// @route   PUT /api/users/me/signing-key
// @desc    Replace the voter's signing key. Needs the account password and
//          the emailed code, because the key is what ties a vote to a device.
//          The nullifier is derived from the user ID, so a new key cannot be
//          used to vote twice.
// @access  Private
router.put("/me/signing-key", auth, userCodeLimiter, async (req, res) => {
  try {
    const { password, code, publicKey } = req.body;
    if (
      typeof password !== "string" ||
      !password ||
      !code ||
      typeof publicKey !== "string" ||
      publicKey.length > 1024 ||
      !isP256PublicKey(publicKey)
    ) {
      return res.status(400).json({
        message: "Password, verification code and a P-256 public key are required.",
      });
    }

    const [users] = await pool.query(
      "SELECT institution_id, password FROM users WHERE id = ?",
      [req.user.id],
    );
    if (users.length === 0) {
      return res.status(404).json({ message: "User not found" });
    }
    const user = users[0];

    if (!(await comparePassword(password, user.password))) {
      return res.status(400).json({ message: "Invalid password" });
    }

    const result = await otpService.verifyOTP(user.institution_id, code);
    if (
      !result.valid ||
      !(await otpService.consumeVerification(
        user.institution_id,
        result.registrationToken,
      ))
    ) {
      return res.status(400).json({
        message: result.valid
          ? "Verification is no longer valid. Please request a new code."
          : result.message,
      });
    }

    await pool.query("UPDATE users SET public_key = ? WHERE id = ?", [
      publicKey,
      req.user.id,
    ]);

    await auditLogger.log({
      type: "SIGNING_KEY_REPLACED",
      category: "auth",
      userId: req.user.id,
      ipAddress: req.ip,
      userAgent: req.get("user-agent"),
      targetType: "user",
      targetId: user.institution_id,
      severity: "warning",
    });

    res.json({ message: "Signing key replaced", publicKey });
  } catch (err) {
    console.error("Signing key replace error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

const auditPasswordEvent = (type, req, userId, institutionId) =>
  auditLogger.log({
    type,
    category: "auth",
    userId,
    ipAddress: req.ip,
    userAgent: req.get("user-agent"),
    targetType: "user",
    targetId: institutionId,
    severity: "warning",
  });

// @route   POST /api/users/change-password
// @desc    Change the password of the logged-in user (voter or admin). Every
//          session issued before this moment stops working, including this
//          one: the caller logs in again.
// @access  Private
router.post(
  "/change-password",
  auth,
  changePasswordLimiter,
  validateChangePassword,
  async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body;
      const [users] = await pool.query(
        "SELECT institution_id, password FROM users WHERE id = ?",
        [req.user.id],
      );
      if (users.length === 0) {
        return res.status(404).json({ message: "User not found" });
      }
      const user = users[0];

      if (!(await comparePassword(currentPassword, user.password))) {
        return res
          .status(400)
          .json({ message: "Current password is incorrect" });
      }
      if (currentPassword === newPassword) {
        return res.status(400).json({
          message: "The new password must be different from the current one",
        });
      }

      const hashedPassword = await hashPassword(newPassword);
      await pool.query(
        "UPDATE users SET password = ?, password_changed_at = ? WHERE id = ?",
        [hashedPassword, Date.now(), req.user.id],
      );

      // iat has whole-second precision: end this very session explicitly
      if (req.user.jti) {
        await tokenBlacklist.add(req.user.jti, req.user.exp * 1000);
      }
      res.clearCookie(sessionCookieName(req));
      await auditPasswordEvent(
        "PASSWORD_CHANGED",
        req,
        req.user.id,
        user.institution_id,
      );

      res.json({ message: "Password changed. Please log in again." });
    } catch (err) {
      console.error("Change password error:", err.message);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// Reset codes live in otp_codes under their own key, so they can neither use
// up nor replace a registration or new-device code. ":" cannot occur in an ID.
const resetKey = (institutionId) => `RESET:${institutionId}`;
// Longer than the 6 digits of the other codes: this route is public
const RESET_CODE_LENGTH = 8;

// @route   POST /api/users/password-reset/code
// @desc    Email a password reset code to a VOTER. Admin and board accounts are
//          not resettable by email (the mailbox alone would give admin rights).
//          Unknown, admin and suspended accounts get the same answer as a real
//          voter and nothing is sent.
// @access  Public
router.post("/password-reset/code", resetCodeLimiter, async (req, res) => {
  const institutionId = normalizeInstitutionId(req.body?.institutionId);
  if (!institutionId) {
    return res.status(400).json({ message: INVALID_ID_MESSAGE });
  }
  try {
    const [users] = await pool.query(
      "SELECT username, email, role, registration_status FROM users WHERE institution_id = ?",
      [institutionId],
    );
    const user = users[0];
    if (
      user &&
      !isAdminRole(user.role) &&
      user.registration_status !== "suspended"
    ) {
      try {
        const otpData = await otpService.createOTP(
          resetKey(institutionId),
          user.email,
          RESET_CODE_LENGTH,
        );
        // Not awaited: an unknown ID must not answer faster than a real one
        emailService
          .sendOTPEmail(
            user.email,
            otpData.code,
            user.username,
            institutionId,
            "reset",
          )
          .catch((err) =>
            console.error("Password reset email failed:", err.message),
          );
      } catch {
        // Cooldown or recent verification: answer like a success
      }
    }
    res.json({
      message:
        "If this ID belongs to a voter account, a reset code was sent to its email address.",
      expiresInMinutes: otpService.OTP_EXPIRY_MINUTES,
    });
  } catch (err) {
    console.error("Password reset code error:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   POST /api/users/password-reset
// @desc    Set a new password with the emailed code. The code works once.
//          Every older session ends (password_changed_at).
// @access  Public
router.post(
  "/password-reset",
  resetLimiter,
  validatePasswordReset,
  async (req, res) => {
    const failed = () =>
      res.status(400).json({
        message:
          "The code is not valid or has expired. Check it or request a new code.",
      });
    try {
      const { code, newPassword } = req.body;
      const institutionId = normalizeInstitutionId(req.body.institutionId);
      if (!institutionId) return failed();

      // verifyOTP counts the attempt atomically; consumeVerification lets
      // exactly one request through
      const key = resetKey(institutionId);
      const result = await otpService.verifyOTP(key, code);
      if (
        !result.valid ||
        !(await otpService.consumeVerification(key, result.registrationToken))
      ) {
        return failed();
      }

      const [users] = await pool.query(
        "SELECT id FROM users WHERE institution_id = ? AND role NOT IN ('admin', 'board_member') AND registration_status <> 'suspended'",
        [institutionId],
      );
      if (users.length === 0) return failed();
      const userId = users[0].id;

      const hashedPassword = await hashPassword(newPassword);
      const [updated] = await pool.query(
        "UPDATE users SET password = ?, password_changed_at = ? WHERE id = ? AND role NOT IN ('admin', 'board_member') AND registration_status <> 'suspended'",
        [hashedPassword, Date.now(), userId],
      );
      if (updated.affectedRows !== 1) return failed();

      await auditPasswordEvent("PASSWORD_RESET", req, userId, institutionId);
      res.json({ message: "Password changed. You can log in now." });
    } catch (err) {
      console.error("Password reset error:", err.message);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// @route   POST /api/users/logout (legacy alias: /api/users/auth/logout)
// @desc    Logout user, revoke token
// @access  Private
const logoutHandler = async (req, res) => {
  if (req.user.jti) {
    await tokenBlacklist.add(req.user.jti, req.user.exp * 1000);
  }
  // Only this app's cookie: logging out of one app must not end the other's session
  res.clearCookie(sessionCookieName(req));
  res.json({ message: "Logged out" });
};
router.post("/logout", auth, logoutHandler);
router.post("/auth/logout", auth, logoutHandler);

module.exports = router;
