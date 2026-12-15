const {
  canonicalJson,
  parseJson,
  formatTime,
  rowHash,
  isCurrentHash,
  safeEqual,
} = require("./auditHash");
const { writeChained, verifyChain } = require("./auditChain");

/**
 * Audit Logger Utility
 * Logs all security-relevant events to the audit_logs table.
 * Each row carries an HMAC over all its columns and the previous row's hash.
 */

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
    return writeChained(
      this.pool,
      "audit_logs",
      "log_hash",
      (previousHash) => this._buildInsert(event, previousHash),
      () =>
        console.error(
          "AUDIT LOG FAILURE - event not logged:",
          event && event.category === "security"
            ? JSON.stringify(event)
            : `${event?.type || "unknown"} (${event?.category || "unknown"})`,
        ),
    );
  }

  _buildInsert(event, previousHash) {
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

    return {
      sql: `INSERT INTO audit_logs 
          (event_type, event_category, user_id, ip_address, user_agent, 
           target_type, target_id, details, severity, previous_hash, log_hash, timestamp) 
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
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
      extra: { logHash: entry.log_hash },
    };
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
    const chain = await verifyChain(this.pool, {
      table: "audit_logs",
      columns: AUDIT_COLUMNS,
      hashColumn: "log_hash",
      isProtected: (row) => isCurrentHash(row.log_hash),
      rowMatches: (row) =>
        safeEqual(this.calculateLogHash(row, row.previous_hash), row.log_hash),
    });
    if (!chain.valid) return chain;
    return {
      ...chain,
      reason:
        chain.legacy > 0
          ? `Chain intact; ${chain.legacy} older row(s) predate the HMAC and cannot be verified`
          : "Chain intact",
    };
  }
}

module.exports = AuditLogger;
