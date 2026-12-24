const express = require("express");
const router = express.Router();
const { pool } = require("../../config/db");
const { auth, adminAuth } = require("../../middleware/auth");
const AdminAuditLogger = require("../../utils/adminAuditLogger");
const { withAdminAudit } = require("../../middleware/auditMiddleware");
const { getClientIp } = require("./clientIp");

const adminLogger = new AdminAuditLogger(pool);

// @route   GET /api/elections/admin
// @desc    Get all elections with stats (admin only)
// @access  Admin only
router.get("/admin/all", auth, adminAuth, async (req, res) => {
  try {
    const [elections] = await pool.query(
      `SELECT e.*,
        (SELECT COUNT(*) FROM candidates c WHERE c.election_id = e.id) AS candidates_count,
        (SELECT COUNT(*) FROM voter_registrations vr WHERE vr.election_id = e.id) AS registrations_count,
        (SELECT COUNT(*) FROM votes_meta vm WHERE vm.election_id = e.id) AS votes_count
       FROM elections e ORDER BY e.created_at DESC`,
    );

    const electionIds = elections.map((e) => e.id);
    const [allCandidates] =
      electionIds.length > 0
        ? await pool.query(
            "SELECT id, name, description, election_id, is_locked FROM candidates WHERE election_id IN (?) ORDER BY election_id, name",
            [electionIds],
          )
        : [[]];
    const candidatesByElection = new Map();
    for (const c of allCandidates) {
      if (!candidatesByElection.has(c.election_id)) {
        candidatesByElection.set(c.election_id, []);
      }
      candidatesByElection.get(c.election_id).push(c);
    }

    // No per-candidate counts here: tallying every released election makes the
    // list too slow. GET /api/elections/:id counts one election.
    for (const election of elections) {
      election.resultsReleased = !!election.results_released;
      election.candidates = (candidatesByElection.get(election.id) || []).map(
        (c) => ({ ...c, votes_count: null }),
      );
    }

    res.json(elections.map(({ tally_key, ...safe }) => safe));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/admin/audit-logs
// @desc    Get audit logs of all admins (admin only)
// @access  Admin only
const positiveInt = (value) => {
  const n = parseInt(value, 10);
  return n > 0 ? n : null;
};

router.get("/admin/audit-logs", auth, adminAuth, async (req, res) => {
  try {
    const { action, status } = req.query;
    const adminId = positiveInt(req.query.adminId);
    const clientIp = getClientIp(req);

    if (status && status !== "success" && status !== "failed") {
      return res.status(400).json({ message: "Invalid status filter" });
    }

    const logs = await adminLogger.getAdminLogs({
      adminId,
      // A repeated ?action= arrives as an array, which SQL cannot compare
      action: typeof action === "string" ? action : null,
      status,
      limit: Math.min(positiveInt(req.query.limit) || 100, 200),
      offset: positiveInt(req.query.offset) || 0,
    });

    // Log the audit access
    await adminLogger.logSecurityEvent(
      req.user.id,
      "AUDIT_LOG_ACCESSED",
      "LOW",
      `Admin accessed audit logs for ${adminId ? `admin #${adminId}` : "all admins"}`,
      { targetAdminId: adminId, ipAddress: clientIp },
    );

    res.json({ logs: logs.logs, total: logs.total });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   POST /api/admin/verify-audit-integrity
// @desc    Verify integrity of audit log
// @access  Admin only
router.post(
  "/admin/verify-audit-integrity/:logId",
  auth,
  adminAuth,
  async (req, res) => {
    try {
      const { logId } = req.params;
      const adminId = req.user.id;
      const clientIp = getClientIp(req);

      const result = await adminLogger.verifyAuditIntegrity(logId);

      // Log the verification
      await adminLogger.logSecurityEvent(
        adminId,
        "AUDIT_INTEGRITY_CHECK",
        "MEDIUM",
        `Audit integrity verified for log #${logId} - Result: ${result.valid ? "VALID" : "INVALID"}`,
        { logId, valid: result.valid, ipAddress: clientIp },
      );

      res.json(result);
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// @route   POST /api/elections/:id/release
// @desc    Release election results (decrypt tally)
// @access  Admin only
const auditRelease = withAdminAudit("RELEASE_RESULTS", "elections");

router.post("/:id/release", auth, adminAuth, auditRelease, async (req, res) => {
  try {
    const electionId = req.params.id;

    const [elections] = await pool.query(
      "SELECT id, results_released, status, end_date FROM elections WHERE id = ?",
      [electionId],
    );

    if (elections.length === 0) {
      return res.status(404).json({ message: "Election not found" });
    }

    if (elections[0].results_released) {
      return res.status(400).json({ message: "Results already released" });
    }

    // Releasing results while voting is still open would let partial
    // results influence the remaining voters
    const ended =
      elections[0].status === "completed" ||
      new Date(elections[0].end_date) < new Date();
    if (!ended) {
      return res.status(403).json({
        message: "Results can only be released after voting has ended",
      });
    }

    await pool.query(
      "UPDATE elections SET results_released = TRUE, results_released_at = NOW() WHERE id = ?",
      [electionId],
    );

    res.json({
      message: "Results released successfully",
      resultsReleased: true,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
