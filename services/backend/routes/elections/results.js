const express = require("express");
const router = express.Router();
const { computeElectionTally } = require("../../services/tally");
const { pool } = require("../../config/db");
const { auth, adminAuth } = require("../../middleware/auth");
const AdminAuditLogger = require("../../utils/adminAuditLogger");
const { withAdminAudit } = require("../../middleware/auditMiddleware");

const adminLogger = new AdminAuditLogger(pool);

// req.ip honours the trust-proxy setting; raw X-Forwarded-For is client-controlled
function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

// @route   GET /api/elections/admin
// @desc    Get all elections with stats (admin only)
// @access  Admin only
router.get("/admin/all", auth, adminAuth, async (req, res) => {
  try {
    const [elections] = await pool.query(
      "SELECT e.*, COUNT(DISTINCT c.id) as candidates_count, COUNT(DISTINCT vr.id) as registrations_count, COUNT(DISTINCT vm.id) as votes_count FROM elections e LEFT JOIN candidates c ON e.id = c.election_id LEFT JOIN voter_registrations vr ON e.id = vr.election_id LEFT JOIN votes_meta vm ON e.id = vm.election_id GROUP BY e.id ORDER BY e.created_at DESC",
    );

    // Get candidates + tally votes per candidate by decoding encrypted ballots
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

    for (const election of elections) {
      const candidates = candidatesByElection.get(election.id) || [];
      election.resultsReleased = !!election.results_released;

      // No tally exposed or even computed before release (H-17, M-44)
      if (!election.results_released) {
        election.candidates = candidates.map((c) => ({ ...c, votes_count: null }));
        continue;
      }

      try {
        const result = await computeElectionTally(election, candidates);
        election.candidates = candidates.map((c) => ({
          ...c,
          votes_count: result.tally[String(c.id)] || 0,
        }));
        election.integrity = result.integrity;
      } catch (tallyErr) {
        console.error(`Tally for election #${election.id} failed:`, tallyErr.message);
        election.candidates = candidates.map((c) => ({ ...c, votes_count: null }));
        election.tallyError = "Ledger unreachable";
      }
    }

    res.json(elections.map(({ tally_key, ...safe }) => safe));
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/admin/audit-logs
// @desc    Get audit logs (admin only)
// @access  Admin only
router.get("/admin/audit-logs", auth, adminAuth, async (req, res) => {
  try {
    const { adminId, limit = 100, offset = 0 } = req.query;
    const clientIp = getClientIp(req);

    const logs = await adminLogger.getAdminLogs(
      adminId || req.user.id,
      parseInt(limit),
      parseInt(offset),
    );

    // Log the audit access
    await adminLogger.logSecurityEvent(
      req.user.id,
      "AUDIT_LOG_ACCESSED",
      "LOW",
      `Admin accessed audit logs for admin #${adminId || req.user.id}`,
      { targetAdminId: adminId || req.user.id, ipAddress: clientIp },
    );

    res.json({ logs: logs.logs, total: logs.total });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/admin/security-logs
// @desc    Get security logs (admin only)
// @access  Admin only
router.get("/admin/security-logs", auth, adminAuth, async (req, res) => {
  try {
    const { limit = 100, offset = 0 } = req.query;

    const logs = await adminLogger.getSecurityLogs(
      parseInt(limit),
      parseInt(offset),
    );

    res.json(logs);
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
