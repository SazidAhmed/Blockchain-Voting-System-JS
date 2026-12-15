const {
  canonicalJson,
  parseJson,
  formatTime,
  rowHash,
  isCurrentHash,
  safeEqual,
} = require("./auditHash");

/**
 * Audit Logger Utility
 * Logs all security-relevant events to the audit_logs table.
 * Each row carries an HMAC over all its columns and the previous row's hash.
 */

const MAX_DEADLOCK_RETRIES = 3;
// A request waits at most this long for its audit row; the write itself
// stays queued and still completes
const MAX_REQUEST_WAIT_MS = 2000;
const VERIFY_BATCH_SIZE = 1000;

// One backend process: writes from every AuditLogger instance go through this
// queue, one at a time. Concurrent "lock the newest row, then insert"
// transactions deadlock, and a deadlock used to drop the event.
let writeQueue = Promise.resolve();

function enqueue(task) {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => {});
  return run;
}

const AUDIT_COLUMNS =
  "id, event_type, event_category, user_id, ip_address, user_agent, target_type, target_id, details, severity, previous_hash, log_hash, timestamp";

class AuditLogger {
  constructor(pool) {
    this.pool = pool;
  }

  /**
   * HMAC over every meaningful column and the previous hash (tamper detection).
   * `entry.details` may be the stored JSON text or the parsed value.
   */
  calculateLogHash(entry, previousHash) {
    return rowHash("audit_logs", [
      entry.event_type,
      entry.event_category,
      entry.user_id,
      entry.ip_address,
      entry.user_agent,
      entry.target_type,
      entry.target_id,
      canonicalJson(parseJson(entry.details)),
      entry.severity,
      formatTime(entry.timestamp),
      previousHash,
    ]);
  }

  /**
   * Log an audit event
   * @param {Object} event - The event to log
   * @param {string} event.type - Event type (VOTE_CAST, USER_LOGIN, etc.)
   * @param {string} event.category - Category (auth, vote, election, node, admin, security)
   * @param {number} event.userId - User ID (nullable)
   * @param {string} event.ipAddress - IP address
   * @param {string} event.userAgent - User agent string
   * @param {string} event.targetType - Resource type (election, user, vote, etc.)
   * @param {string} event.targetId - Resource ID
   * @param {Object} event.details - Additional details (will be JSON stringified)
   * @param {string} event.severity - Severity level (info, warning, error, critical)
   * @returns {Promise<{success: boolean}>} never rejects: an audit failure must not break the request
   */
  async log(event) {
    const done = enqueue(() => this._write(event)).catch((error) => {
      console.error(
        "AUDIT LOG FAILURE - event not logged:",
        event && event.category === "security"
          ? JSON.stringify(event)
          : `${event?.type || "unknown"} (${event?.category || "unknown"})`,
      );
      return { success: false, error: error.message };
    });

    let timer;
    const waited = new Promise((resolve) => {
      timer = setTimeout(
        () => resolve({ success: false, queued: true }),
        MAX_REQUEST_WAIT_MS,
      );
      timer.unref?.();
    });
    try {
      return await Promise.race([done, waited]);
    } finally {
      clearTimeout(timer);
    }
  }

  async _write(event) {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this._insert(event);
      } catch (error) {
        if (error.code !== "ER_LOCK_DEADLOCK" || attempt >= MAX_DEADLOCK_RETRIES) {
          throw error;
        }
      }
    }
  }

  async _insert(event) {
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      try {
        const [lastLogs] = await connection.query(
          "SELECT log_hash FROM audit_logs ORDER BY id DESC LIMIT 1 FOR UPDATE",
        );
        const previousHash = lastLogs.length > 0 ? lastLogs[0].log_hash : null;

        const entry = {
          event_type: event.type,
          event_category: event.category || "security",
          user_id: event.userId || null,
          ip_address: event.ipAddress || null,
          user_agent: event.userAgent || null,
          target_type: event.targetType || null,
          target_id: event.targetId ? String(event.targetId) : null,
          details: event.details ? JSON.stringify(event.details) : null,
          severity: event.severity || "info",
          previous_hash: previousHash,
          timestamp: new Date(),
        };
        entry.log_hash = this.calculateLogHash(entry, previousHash);

        await connection.query(
          `INSERT INTO audit_logs 
          (event_type, event_category, user_id, ip_address, user_agent, 
           target_type, target_id, details, severity, previous_hash, log_hash, timestamp) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            entry.event_type,
            entry.event_category,
            entry.user_id,
            entry.ip_address,
            entry.user_agent,
            entry.target_type,
            entry.target_id,
            entry.details,
            entry.severity,
            entry.previous_hash,
            entry.log_hash,
            formatTime(entry.timestamp),
          ],
        );

        await connection.commit();
        return { success: true, logHash: entry.log_hash };
      } catch (txError) {
        await connection.rollback().catch(() => {});
        throw txError;
      }
    } finally {
      connection.release();
    }
  }

  /**
   * Log a vote attempt
   */
  async logVote(userId, electionId, success, details, req = null) {
    return this.log({
      type: success ? "VOTE_CAST" : "VOTE_FAILED",
      category: "vote",
      userId,
      ipAddress: req?.ip || req?.connection?.remoteAddress,
      userAgent: req?.get("user-agent"),
      targetType: "election",
      targetId: electionId,
      details: {
        ...details,
        success,
      },
      severity: success ? "info" : "warning",
    });
  }

  /**
   * Log signature verification
   */
  async logSignatureVerification(
    userId,
    electionId,
    success,
    details,
    req = null,
  ) {
    return this.log({
      type: success ? "SIGNATURE_VERIFIED" : "SIGNATURE_FAILED",
      category: "security",
      userId,
      ipAddress: req?.ip || req?.connection?.remoteAddress,
      userAgent: req?.get("user-agent"),
      targetType: "vote",
      targetId: electionId,
      details,
      severity: success ? "info" : "error",
    });
  }

  /**
   * Log double-vote attempt
   */
  async logDoubleVoteAttempt(userId, electionId, details, req = null) {
    return this.log({
      type: "DOUBLE_VOTE_ATTEMPT",
      category: "security",
      userId,
      ipAddress: req?.ip || req?.connection?.remoteAddress,
      userAgent: req?.get("user-agent"),
      targetType: "election",
      targetId: electionId,
      details,
      severity: "warning",
    });
  }

  /**
   * Log user registration
   */
  async logUserRegistration(
    userId,
    institutionId,
    success,
    details,
    req = null,
  ) {
    return this.log({
      type: success ? "USER_REGISTERED" : "REGISTRATION_FAILED",
      category: "auth",
      userId,
      ipAddress: req?.ip || req?.connection?.remoteAddress,
      userAgent: req?.get("user-agent"),
      targetType: "user",
      targetId: institutionId,
      details,
      severity: success ? "info" : "warning",
    });
  }

  /**
   * Log user login
   */
  async logUserLogin(userId, institutionId, success, details, req = null) {
    return this.log({
      type: success ? "USER_LOGIN" : "LOGIN_FAILED",
      category: "auth",
      userId: success ? userId : null,
      ipAddress: req?.ip || req?.connection?.remoteAddress,
      userAgent: req?.get("user-agent"),
      targetType: "user",
      targetId: institutionId,
      details,
      severity: success ? "info" : "warning",
    });
  }

  /**
   * Verify the whole audit_logs chain, oldest to newest, in batches by id.
   * Rows from before the HMAC change (no "v2:" prefix) cannot be verified and
   * are counted as legacy; a legacy row after a v2 row is tampering. Removing
   * the newest rows cannot be detected: nothing after them points back.
   */
  async verifyIntegrity() {
    let lastId = 0;
    let previous = null;
    let seenCurrent = false;
    let checked = 0;
    let legacy = 0;

    const fail = (id, reason) => ({
      valid: false,
      reason,
      brokenAtId: id,
      checked,
      legacy,
    });

    for (;;) {
      const [rows] = await this.pool.query(
        `SELECT ${AUDIT_COLUMNS} FROM audit_logs WHERE id > ? ORDER BY id ASC LIMIT ?`,
        [lastId, VERIFY_BATCH_SIZE],
      );
      if (rows.length === 0) break;

      for (const row of rows) {
        checked++;
        if (!isCurrentHash(row.log_hash)) {
          if (seenCurrent) {
            return fail(row.id, `Row #${row.id} has no HMAC after protected rows - tampering`);
          }
          legacy++;
        } else {
          if (previous === null) {
            if (row.previous_hash !== null) {
              return fail(row.id, `Row #${row.id} points to an earlier row that is missing - rows were removed`);
            }
          } else if (
            row.previous_hash === null ||
            !safeEqual(row.previous_hash, previous.log_hash)
          ) {
            return fail(row.id, `Chain broken at row #${row.id}: the row before it was removed or changed`);
          }
          if (!safeEqual(this.calculateLogHash(row, row.previous_hash), row.log_hash)) {
            return fail(row.id, `Row #${row.id} does not match its hash - tampering`);
          }
          seenCurrent = true;
        }
        previous = row;
        lastId = row.id;
      }
    }

    return {
      valid: true,
      reason:
        legacy > 0
          ? `Chain intact; ${legacy} older row(s) predate the HMAC and cannot be verified`
          : "Chain intact",
      checked,
      legacy,
    };
  }
}

module.exports = AuditLogger;
