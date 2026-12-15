/**
 * Admin Audit Logger
 * Comprehensive logging for all admin activities
 */

const {
  canonicalJson,
  parseJson,
  formatTime,
  rowHash,
  isCurrentHash,
  safeEqual,
} = require("./auditHash");
const AuditLogger = require("./auditLogger");

// HMAC over every meaningful column; the same fields are read back to verify
function adminRowHash(row) {
  return rowHash("admin_audit_logs", [
    row.admin_id,
    row.action_type,
    row.resource_type,
    row.resource_id,
    canonicalJson(parseJson(row.changes)),
    row.reason,
    row.ip_address,
    row.user_agent,
    canonicalJson(parseJson(row.metadata)),
    formatTime(row.timestamp),
    row.status,
  ]);
}

class AdminAuditLogger {
  constructor(pool) {
    this.pool = pool;
  }

  /**
   * Generate audit log entry with cryptographic signature
   */
  async logAdminAction(
    adminId,
    actionType,
    resourceType,
    resourceId,
    changes,
    metadata = {},
  ) {
    try {
      const timestamp = new Date();
      const ipAddress = metadata.ipAddress || "unknown";
      const userAgent = metadata.userAgent || "unknown";
      const changesJson = JSON.stringify(changes);
      const metadataJson = JSON.stringify(metadata);

      const changeHash = adminRowHash({
        admin_id: adminId,
        action_type: actionType,
        resource_type: resourceType,
        resource_id: resourceId,
        changes: changesJson,
        reason: null,
        ip_address: ipAddress,
        user_agent: userAgent,
        metadata: metadataJson,
        timestamp,
        status: "success",
      });

      const query = `
        INSERT INTO admin_audit_logs 
        (admin_id, action_type, resource_type, resource_id, changes, change_hash, 
         ip_address, user_agent, metadata, timestamp, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      const [result] = await this.pool.query(query, [
        adminId,
        actionType,
        resourceType,
        resourceId,
        changesJson,
        changeHash,
        ipAddress,
        userAgent,
        metadataJson,
        formatTime(timestamp),
        "success",
      ]);

      console.log(
        `✓ Admin Action Logged: ${actionType} on ${resourceType} #${resourceId} by admin #${adminId}`,
      );

      return result?.insertId ?? -1;
    } catch (error) {
      console.error("Error logging admin action:", error);
      return -1;
    }
  }

  /**
   * Log failed admin action attempts
   */
  async logFailedAction(
    adminId,
    actionType,
    resourceType,
    resourceId,
    reason,
    metadata = {},
  ) {
    try {
      const timestamp = new Date();
      const ipAddress = metadata.ipAddress || "unknown";
      const metadataJson = JSON.stringify(metadata);

      const changeHash = adminRowHash({
        admin_id: adminId,
        action_type: actionType,
        resource_type: resourceType,
        resource_id: resourceId,
        changes: null,
        reason,
        ip_address: ipAddress,
        user_agent: null,
        metadata: metadataJson,
        timestamp,
        status: "failed",
      });

      const query = `
        INSERT INTO admin_audit_logs 
        (admin_id, action_type, resource_type, resource_id, reason, change_hash,
         ip_address, metadata, timestamp, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      const [result] = await this.pool.query(query, [
        adminId,
        actionType,
        resourceType,
        resourceId,
        reason,
        changeHash,
        ipAddress,
        metadataJson,
        formatTime(timestamp),
        "failed",
      ]);

      console.warn(
        `⚠ Failed Admin Action: ${actionType} on ${resourceType} #${resourceId} - Reason: ${reason}`,
      );

      return result?.insertId ?? -1;
    } catch (error) {
      console.error("Error logging failed action:", error);
      return -1;
    }
  }

  /**
   * Log security-sensitive operations
   */
  async logSecurityEvent(
    adminId,
    eventType,
    severity,
    description,
    metadata = {},
  ) {
    try {
      const timestamp = new Date();

      const query = `
        INSERT INTO admin_security_logs 
        (admin_id, event_type, severity, description, metadata, timestamp)
        VALUES (?, ?, ?, ?, ?, ?)
      `;

      await this.pool.query(query, [
        adminId,
        eventType,
        severity,
        description,
        JSON.stringify(metadata),
        timestamp,
      ]);

      console.log(
        `🔒 Security Event [${severity}]: ${eventType} - ${description}`,
      );
    } catch (error) {
      console.error("Error logging security event:", error);
    }
  }

  /**
   * Get audit logs for an admin
   */
  async getAdminLogs(adminId, limit = 100, offset = 0) {
    try {
      const [logs] = await this.pool.query(
        "SELECT id, admin_id, action_type, resource_type, resource_id, changes, change_hash, action_signature, ip_address, user_agent, metadata, timestamp, status FROM admin_audit_logs WHERE admin_id = ? ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?",
        [adminId, limit, offset],
      );
      const [countResult] = await this.pool.query(
        "SELECT COUNT(*) as total FROM admin_audit_logs WHERE admin_id = ?",
        [adminId],
      );
      return { logs, total: countResult[0].total };
    } catch (error) {
      console.error("Error fetching admin logs:", error);
      throw error;
    }
  }

  /**
   * Get all security events
   */
  async getSecurityLogs(limit = 100, offset = 0) {
    try {
      const [logs] = await this.pool.query(
        "SELECT id, admin_id, event_type, severity, description, metadata, timestamp FROM admin_security_logs ORDER BY timestamp DESC, id DESC LIMIT ? OFFSET ?",
        [limit, offset],
      );
      return logs;
    } catch (error) {
      console.error("Error fetching security logs:", error);
      throw error;
    }
  }

  /**
   * Verify one admin_audit_logs row and the whole audit_logs chain.
   * Answers { valid, reason, ... }; never throws for a failed row.
   */
  async verifyAuditIntegrity(logId) {
    try {
      const [logs] = await this.pool.query(
        `SELECT admin_id, action_type, resource_type, resource_id, changes, reason,
                ip_address, user_agent, metadata, timestamp, status, change_hash
         FROM admin_audit_logs WHERE id = ?`,
        [logId],
      );

      if (logs.length === 0) {
        return { valid: false, reason: "Log not found" };
      }

      const log = logs[0];
      if (!isCurrentHash(log.change_hash)) {
        return {
          valid: false,
          legacy: true,
          reason:
            "Written before keyed hashes were introduced; this row cannot be verified",
        };
      }

      if (!safeEqual(adminRowHash(log), log.change_hash)) {
        return {
          valid: false,
          reason: "Hash mismatch - possible tampering",
        };
      }

      const chain = await new AuditLogger(this.pool).verifyIntegrity();
      if (!chain.valid) {
        return {
          valid: false,
          reason: `Row is intact but the audit_logs chain is broken: ${chain.reason}`,
          chain,
        };
      }

      return { valid: true, reason: "Hash matches; audit_logs chain intact", chain };
    } catch (error) {
      console.error("Error verifying audit log:", error);
      throw error;
    }
  }
}

module.exports = AdminAuditLogger;
