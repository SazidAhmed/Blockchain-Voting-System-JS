const express = require("express");
const router = express.Router();
const crypto = require("crypto");
const { pool } = require("../../config/db");
const { auth, adminAuth } = require("../../middleware/auth");
const {
  validateElectionId,
  validateCreateElection,
  validateUpdateElection,
} = require("../../middleware/validation");
const { withAdminAudit } = require("../../middleware/auditMiddleware");
const AdminAuditLogger = require("../../utils/adminAuditLogger");
const { wrapElectionKey } = require("../../utils/electionKeys");
const { computeElectionTally } = require("../../services/tally");
const { getClientIp } = require("./clientIp");

const adminLogger = new AdminAuditLogger(pool);

// @route   POST /api/elections
// @desc    Create a new election
// @access  Admin only
router.post(
  "/",
  auth,
  adminAuth,
  validateCreateElection,
  withAdminAudit("CREATE_ELECTION", "elections"),
  async (req, res) => {
    try {
      const { title, description, startDate, endDate, candidates } = req.body;
      const adminId = req.user.id;
      const clientIp = getClientIp(req);

      // Validate input
      if (
        !title ||
        !startDate ||
        !endDate ||
        !candidates ||
        candidates.length === 0
      ) {
        await adminLogger.logFailedAction(
          adminId,
          "CREATE_ELECTION",
          "elections",
          null,
          "Invalid input: missing required fields",
          { ipAddress: clientIp },
        );
        return res
          .status(400)
          .json({ message: "Please provide all required fields" });
      }

      // Validate dates
      const start = new Date(startDate);
      const end = new Date(endDate);
      if (start >= end) {
        await adminLogger.logFailedAction(
          adminId,
          "CREATE_ELECTION",
          "elections",
          null,
          "Invalid dates: start date must be before end date",
          { ipAddress: clientIp },
        );
        return res
          .status(400)
          .json({ message: "Start date must be before end date" });
      }

      // Generate RSA keypair for election ballot encryption
      const { generateKeyPair } = require("crypto");
      const { publicKey: electionPublicKey, privateKey: tallyKey } =
        await new Promise((resolve, reject) => {
          generateKeyPair(
            "rsa",
            {
              modulusLength: 2048,
              publicKeyEncoding: { type: "spki", format: "pem" },
              privateKeyEncoding: { type: "pkcs8", format: "pem" },
            },
            (err, publicKey, privateKey) => {
              if (err) reject(err);
              else resolve({ publicKey, privateKey });
            },
          );
        });

      const connection = await pool.getConnection();
      let electionId;
      try {
        await connection.beginTransaction();

        // The election, its candidates and registrations commit together
        const [result] = await connection.query(
          "INSERT INTO elections (title, description, start_date, end_date, status, created_by, public_key, tally_key, is_locked) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [
            title,
            description,
            startDate,
            endDate,
            "pending",
            adminId,
            electionPublicKey,
            // Stored encrypted under TALLY_KEY_ENCRYPTION_KEY, never as plain PEM
            wrapElectionKey(tallyKey),
            false,
          ],
        );
        electionId = result.insertId;

        // Batch insert candidates
        if (candidates && candidates.length > 0) {
          const candidateValues = candidates.map((c) => [
            electionId,
            c.name,
            c.description || null,
            false,
          ]);
          await connection.query(
            "INSERT INTO candidates (election_id, name, description, is_locked) VALUES ?",
            [candidateValues],
          );
        }

        // Auto-register every existing voter account for this new election
        // (election administrators cannot vote)
        try {
          const [existingUsers] = await connection.query(
            "SELECT id FROM users WHERE role NOT IN ('admin', 'board_member')",
          );
          if (existingUsers.length > 0) {
            const regValues = existingUsers.map((u) => [
              u.id,
              electionId,
              crypto.randomBytes(32).toString("hex"),
              "registered",
            ]);
            await connection.query(
              "INSERT IGNORE INTO voter_registrations (user_id, election_id, registration_token, status) VALUES ?",
              [regValues],
            );
            console.log(
              `✅ Auto-registered ${existingUsers.length} existing user(s) for election #${electionId}`,
            );
          }
        } catch (regErr) {
          console.warn(
            "Warning: Could not auto-register existing users for new election:",
            regErr.message,
          );
        }

        await connection.commit();
      } catch (txErr) {
        await connection.rollback();
        throw txErr;
      } finally {
        connection.release();
      }

      // Log security event
      await adminLogger.logSecurityEvent(
        adminId,
        "ELECTION_CREATED",
        "LOW",
        `Election #${electionId} created with ${candidates.length} candidates`,
        { electionId, title },
      );

      res.status(201).json({
        message: "Election created successfully",
        electionId,
        title,
        startDate,
        endDate,
        publicKey: electionPublicKey,
      });
    } catch (err) {
      console.error(err);
      await adminLogger.logFailedAction(
        req.user.id,
        "CREATE_ELECTION",
        "elections",
        null,
        `Server error: ${err.message}`,
        { ipAddress: getClientIp(req) },
      );
      res.status(500).json({ message: "Server error" });
    }
  },
);

// @route   GET /api/elections
// @desc    Get all elections
// @access  Public
router.get("/", async (req, res) => {
  try {
    const parsedLimit = parseInt(req.query.limit, 10);
    const parsedOffset = parseInt(req.query.offset, 10);
    const limit = parsedLimit > 0 ? Math.min(parsedLimit, 200) : 20;
    const offset = parsedOffset > 0 ? parsedOffset : 0;
    const [elections] = await pool.query(
      `SELECT id, title, description, start_date, end_date, status, created_at FROM elections
       ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
      [limit, offset],
    );

    res.json(elections);
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/elections/my-votes
// @desc    IDs of the elections the caller has voted in
// @access  Private
// Registered before /:id so that "my-votes" is not read as an election ID.
router.get("/my-votes", auth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT election_id FROM voter_registrations WHERE user_id = ? AND status = 'voted'",
      [req.user.id],
    );
    res.json({ electionIds: rows.map((r) => r.election_id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/elections/:id
// @desc    Get election by ID with candidates
// @access  Public
router.get("/:id", validateElectionId, async (req, res) => {
  try {
    const [elections] = await pool.query(
      "SELECT id, title, description, start_date, end_date, status, public_key, created_at, results_released, tally_key FROM elections WHERE id = ?",
      [req.params.id],
    );

    if (elections.length === 0) {
      return res.status(404).json({ message: "Election not found" });
    }

    const election = elections[0];

    // Get candidates
    const [candidates] = await pool.query(
      "SELECT id, name, description FROM candidates WHERE election_id = ?",
      [req.params.id],
    );

    const { tally_key, ...safeElection } = election;

    // Nothing is decrypted before results are released (H-17, M-44); after
    // release the tally is computed from the blockchain ledger (cached).
    if (!election.results_released) {
      return res.json({
        ...safeElection,
        candidates: candidates.map((c) => ({ ...c, votes_count: null })),
        resultsReleased: false,
      });
    }

    let result;
    try {
      result = await computeElectionTally(election, candidates);
    } catch (tallyErr) {
      console.error(`Tally for election #${election.id} failed:`, tallyErr.message);
      return res.json({
        ...safeElection,
        candidates: candidates.map((c) => ({ ...c, votes_count: null })),
        resultsReleased: true,
        tallyError: "Results are temporarily unavailable (ledger unreachable)",
      });
    }

    res.json({
      ...safeElection,
      candidates: candidates.map((c) => ({
        ...c,
        votes_count: result.tally[String(c.id)] || 0,
      })),
      totalVotes: result.totalVotes,
      resultsReleased: true,
      integrity: result.integrity,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   PUT /api/elections/:id
// @desc    Update election details
// @access  Admin only
router.put("/:id", auth, adminAuth, validateUpdateElection, async (req, res) => {
  try {
    const { title, description, startDate, endDate, candidates } = req.body;
    const electionId = Number(req.params.id);

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();

      // Checked with the row held, so an activation cannot slip in before the write
      const [[election]] = await connection.query(
        "SELECT id, start_date, status, is_locked FROM elections WHERE id = ? FOR UPDATE",
        [electionId],
      );
      const refuse = async (code, body) => {
        await connection.rollback();
        return res.status(code).json(body);
      };

      if (!election) {
        return await refuse(404, { message: "Election not found" });
      }

      const now = new Date();

      if (election.is_locked) {
        return await refuse(403, {
          message: "Cannot update a locked election",
          reason: "Locked elections are immutable",
        });
      }

      // Prevent updating active elections
      if (election.status !== "pending") {
        return await refuse(403, {
          message: "Only pending elections can be updated",
          reason: "Elections cannot be modified once activated or completed",
        });
      }

      // Prevent updating elections that have already started
      if (new Date(election.start_date) <= now) {
        return await refuse(403, {
          message: "Cannot update election after it has started",
          reason: "Election has already begun and cannot be modified",
        });
      }

      if (new Date(startDate) <= now) {
        return await refuse(400, {
          message: "Start date must be in the future",
        });
      }

      await connection.query(
        "UPDATE elections SET title = ?, description = ?, start_date = ?, end_date = ? WHERE id = ?",
        [title, description || "", new Date(startDate), new Date(endDate), electionId],
      );

      if (Array.isArray(candidates)) {
        // Only candidates of THIS election may be updated. The previous
        // INSERT ... ON DUPLICATE KEY UPDATE with a client-supplied id could
        // rename a candidate of any other (even active or locked) election.
        const [existing] = await connection.query(
          "SELECT id FROM candidates WHERE election_id = ? FOR UPDATE",
          [electionId],
        );
        const ownIds = new Set(existing.map((c) => Number(c.id)));
        const keepIds = [];
        for (const c of candidates) {
          if (c.id !== undefined && c.id !== null) {
            if (!ownIds.has(Number(c.id))) {
              await connection.rollback();
              return res.status(400).json({
                message: `Candidate ${c.id} does not belong to this election`,
              });
            }
            keepIds.push(Number(c.id));
          }
        }

        if (keepIds.length > 0) {
          await connection.query(
            "DELETE FROM candidates WHERE election_id = ? AND id NOT IN (?)",
            [electionId, keepIds],
          );
        } else {
          await connection.query(
            "DELETE FROM candidates WHERE election_id = ?",
            [electionId],
          );
        }

        for (const c of candidates) {
          if (c.id !== undefined && c.id !== null) {
            await connection.query(
              "UPDATE candidates SET name = ?, description = ? WHERE id = ? AND election_id = ?",
              [c.name, c.description || "", Number(c.id), electionId],
            );
          } else {
            await connection.query(
              "INSERT INTO candidates (election_id, name, description, is_locked) VALUES (?, ?, ?, FALSE)",
              [electionId, c.name, c.description || ""],
            );
          }
        }
      }

      await connection.commit();
    } catch (txErr) {
      await connection.rollback();
      throw txErr;
    } finally {
      connection.release();
    }

    await adminLogger.logAdminAction(
      req.user.id,
      "UPDATE_ELECTION",
      "elections",
      electionId,
      { title, startDate, endDate, candidateCount: candidates?.length },
      { ipAddress: getClientIp(req) },
    );

    res.json({ message: "Election updated successfully" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});


// @route   PATCH /api/elections/:id/status
// @desc    Update election status
// @access  Admin only
const STATUS_ACTIONS = {
  active: "ACTIVATE_ELECTION",
  completed: "DEACTIVATE_ELECTION",
};

const auditStatusChange = withAdminAudit(
  (req) => STATUS_ACTIONS[req.body?.status] || "UPDATE_ELECTION_STATUS",
  "elections",
);

router.patch("/:id/status", auth, adminAuth, auditStatusChange, async (req, res) => {
  try {
    const { status } = req.body;
    const electionId = req.params.id;

    const VALID_TRANSITIONS = {
      pending: ["active"],
      active: ["completed"],
      completed: [],
    };

    if (!VALID_TRANSITIONS[status]) {
      return res.status(400).json({ message: "Invalid status" });
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      // Holding the row keeps candidate changes out until the status is saved
      const [[current]] = await connection.query(
        "SELECT status, end_date FROM elections WHERE id = ? FOR UPDATE",
        [electionId],
      );
      const refuse = async (code, message) => {
        await connection.rollback();
        return res.status(code).json({ message });
      };

      if (!current) return await refuse(404, "Election not found");

      if (!VALID_TRANSITIONS[current.status]?.includes(status)) {
        return await refuse(
          403,
          `Cannot transition from '${current.status}' to '${status}'. Allowed: ${VALID_TRANSITIONS[current.status]?.join(", ") || "none"}`,
        );
      }

      if (status === "active") {
        if (new Date(current.end_date) <= new Date()) {
          return await refuse(
            400,
            "Cannot activate an election whose end date has passed",
          );
        }
        const [[{ total }]] = await connection.query(
          "SELECT COUNT(*) AS total FROM candidates WHERE election_id = ?",
          [electionId],
        );
        if (Number(total) < 2) {
          return await refuse(
            400,
            "At least 2 candidates are required to activate an election",
          );
        }
      }

      await connection.query("UPDATE elections SET status = ? WHERE id = ?", [
        status,
        electionId,
      ]);
      await connection.commit();
    } catch (txErr) {
      await connection.rollback();
      throw txErr;
    } finally {
      connection.release();
    }

    res.json({ message: "Election status updated successfully", status });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   PATCH /api/elections/:id/lock
// @desc    Lock election (prevent mutations after start)
// @access  Admin only
router.patch("/:id/lock", auth, adminAuth, async (req, res) => {
  try {
    const electionId = req.params.id;
    const adminId = req.user.id;
    const clientIp = getClientIp(req);

    // Check election exists
    const [elections] = await pool.query(
      "SELECT id, status FROM elections WHERE id = ?",
      [electionId],
    );
    if (elections.length === 0) {
      return res.status(404).json({ message: "Election not found" });
    }

    const election = elections[0];

    // Lock the election
    const now = new Date();
    await pool.query(
      "UPDATE elections SET is_locked = TRUE, locked_at = ?, locked_by = ? WHERE id = ?",
      [now, adminId, electionId],
    );

    // Lock all candidates
    await pool.query(
      "UPDATE candidates SET is_locked = TRUE, locked_at = ? WHERE election_id = ?",
      [now, electionId],
    );

    // Log the action
    await adminLogger.logAdminAction(
      adminId,
      "LOCK_ELECTION",
      "elections",
      electionId,
      { previousStatus: election.status, lockedAt: now },
      { ipAddress: clientIp },
    );

    await adminLogger.logSecurityEvent(
      adminId,
      "ELECTION_LOCKED",
      "MEDIUM",
      `Election #${electionId} locked - no more mutations allowed`,
      { electionId },
    );

    res.json({ message: "Election locked successfully" });
  } catch (err) {
    console.error(err);
    await adminLogger.logFailedAction(
      req.user.id,
      "LOCK_ELECTION",
      "elections",
      req.params.id,
      err.message,
      { ipAddress: getClientIp(req) },
    );
    res.status(500).json({ message: "Server error" });
  }
});

// @route   DELETE /api/elections/:id
// @desc    Delete an election
// @access  Admin only
const auditDelete = withAdminAudit("DELETE_ELECTION", "elections");

const refuseLockedDelete = (res) =>
  res.status(403).json({
    message: "Cannot delete a locked election",
    reason: "Locked elections are immutable",
  });

router.delete("/:id", auth, adminAuth, auditDelete, async (req, res) => {
  try {
    const electionId = req.params.id;

    // Check if election exists and get current details
    const [elections] = await pool.query(
      "SELECT id, start_date, status, title, is_locked FROM elections WHERE id = ?",
      [electionId],
    );

    if (elections.length === 0) {
      return res.status(404).json({ message: "Election not found" });
    }

    const election = elections[0];
    if (election.is_locked) return refuseLockedDelete(res);
    const now = new Date();
    const electionStartDate = new Date(election.start_date);

    // Prevent deletion only if election is ACTIVE and has already started
    // Deactivated elections can be deleted even after start date
    if (election.status === "active" && electionStartDate <= now) {
      return res.status(403).json({
        message: "Cannot delete active election after it has started",
        reason:
          "Election is active and has already begun. Deactivate it first if you need to delete it.",
        election: election.title,
      });
    }

    // Delete related data first
    // Recorded votes are evidence of the election; never delete them
    const [[{ votes }]] = await pool.query(
      "SELECT COUNT(*) AS votes FROM votes_meta WHERE election_id = ?",
      [electionId],
    );
    if (Number(votes) > 0) {
      return res.status(403).json({
        message: "Elections with recorded votes cannot be deleted",
        election: election.title,
      });
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      // A lock set since the check above must not be missed: hold the row
      const [[current]] = await connection.query(
        "SELECT is_locked FROM elections WHERE id = ? FOR UPDATE",
        [electionId],
      );
      if (!current) {
        await connection.rollback();
        return res.status(404).json({ message: "Election not found" });
      }
      if (current.is_locked) {
        await connection.rollback();
        return refuseLockedDelete(res);
      }
      await connection.query(
        "DELETE FROM voter_registrations WHERE election_id = ?",
        [electionId],
      );
      await connection.query("DELETE FROM candidates WHERE election_id = ?", [
        electionId,
      ]);
      await connection.query("DELETE FROM elections WHERE id = ?", [
        electionId,
      ]);
      await connection.commit();
    } catch (txErr) {
      await connection.rollback();
      throw txErr;
    } finally {
      connection.release();
    }

    res.json({ message: "Election deleted successfully" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
