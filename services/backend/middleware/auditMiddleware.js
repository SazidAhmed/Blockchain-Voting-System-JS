const AdminAuditLogger = require("../utils/adminAuditLogger");
const { pool } = require("../config/db");

const adminLogger = new AdminAuditLogger(pool);

// actionType is a name, or a function of the request that returns one
function withAdminAudit(action, resourceType) {
  return (req, res, next) => {
    res.on("finish", () => {
      const actionType = typeof action === "function" ? action(req) : action;
      const adminId = req.user?.id;
      // req.ip honours the configured trust-proxy setting; the raw
      // X-Forwarded-For header is client-controlled and must not be logged as fact
      const clientIp = req.ip || req.socket?.remoteAddress || "unknown";
      const numericId = Number(req.params.id);
      const resourceId =
        req.params.id && Number.isSafeInteger(numericId)
          ? numericId
          : res.locals.body?.electionId || null;
      const body = {
        ...(res.locals.body || req.body || {}),
        // Non-numeric resource keys (e.g. institution IDs) go into the details
        ...(req.params.id && !Number.isSafeInteger(numericId)
          ? { resourceKey: String(req.params.id) }
          : {}),
      };
      if (res.statusCode < 400) {
        adminLogger.logAdminAction(
          adminId,
          actionType,
          resourceType,
          resourceId,
          body,
          { ipAddress: clientIp, userAgent: req.get("user-agent") },
        );
      } else {
        adminLogger.logFailedAction(
          adminId,
          actionType,
          resourceType,
          resourceId,
          `HTTP ${res.statusCode}: ${JSON.stringify(body)}`.slice(0, 500),
          { ipAddress: clientIp },
        );
      }
    });
    next();
  };
}

module.exports = { withAdminAudit };
