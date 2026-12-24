const express = require("express");
const router = express.Router();
const crypto = require("crypto");
const { pool } = require("../../config/db");
const { auth } = require("../../middleware/auth");
const { voteLimiter } = require("../../middleware/rateLimiter");
const { validateVote } = require("../../middleware/validation");
const { generateToken, verifyECDSASignature } = require("../../utils/signing");
const { deriveNullifier, nullifiersEqual } = require("../../utils/nullifier");
const {
  signVoteTransaction,
  computeTransactionHash,
} = require("../../utils/voteAuthority");
const AuditLogger = require("../../utils/auditLogger");
const auditLogger = new AuditLogger(pool);
const axios = require("axios");
require("dotenv").config();

const blockchainApi = axios.create({
  baseURL: process.env.BLOCKCHAIN_NODE_URL,
  timeout: 15000,
});

// Attach API key for blockchain-node requests when configured
const blockchainApiKey = process.env.BLOCKCHAIN_API_KEY;
if (blockchainApiKey) {
  blockchainApi.defaults.headers.common["x-api-key"] = blockchainApiKey;
}

// Roles that administer elections may not also vote in them
const NON_VOTING_ROLES = new Set(["admin", "board_member"]);

// Accepted clock skew for the client-signed timestamp
const MAX_TIMESTAMP_AGE_MS = 15 * 60 * 1000;
const MAX_TIMESTAMP_SKEW_MS = 2 * 60 * 1000;

async function mineWithRetry(maxRetries = 3, delay = 1000) {
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await blockchainApi.post("/mine");
      return;
    } catch (err) {
      if (attempt === maxRetries) {
        console.error(
          "Mining failed after",
          maxRetries,
          "attempts:",
          err.message,
        );
      } else {
        console.warn(
          "Mining attempt",
          attempt,
          "failed, retrying in",
          delay,
          "ms",
        );
        await new Promise((r) => setTimeout(r, delay));
      }
    }
  }
}

// One mining loop per process. A call while a loop runs does not start a
// second one; it asks the running loop for one more round, so every vote
// accepted before the call is in a block when the returned promise settles.
// The promise never rejects (mineWithRetry logs its failures).
let miningRun = null;
let mineAgain = false;
function mine() {
  if (miningRun) {
    mineAgain = true;
    return miningRun;
  }
  miningRun = (async () => {
    try {
      do {
        mineAgain = false;
        await mineWithRetry();
      } while (mineAgain);
    } catch (err) {
      console.error("Mining loop failed:", err.message);
    } finally {
      miningRun = null;
    }
  })();
  return miningRun;
}

// The vote the ledger holds for this nullifier, or null. Pending votes are
// not listed until mined, so mine first and wait for it.
async function findLedgerVote(electionId, nullifier) {
  try {
    await mine();
    const { data } = await blockchainApi.get(
      `/elections/${encodeURIComponent(electionId)}/results`,
    );
    return (data.votes || []).find((v) => v.nullifier === nullifier) || null;
  } catch (err) {
    console.error("Could not read the vote back from the ledger:", err.message);
    return null;
  }
}

async function insertIfNew(connection, sql, params) {
  try {
    await connection.query(sql, params);
  } catch (err) {
    if (err.code !== "ER_DUP_ENTRY") throw err;
  }
}

// Opaque receipt ID — never expose the nullifier (H-02)
function receiptIdFor(transactionHash) {
  return crypto
    .createHash("sha256")
    .update(transactionHash)
    .digest("hex")
    .substring(0, 16);
}

// @route   POST /api/elections/:id/register
// @desc    Register to vote in an election
// @access  Private
router.post("/:id/register", auth, async (req, res) => {
  try {
    const electionId = req.params.id;
    const userId = req.user.id;

    // Check if election exists and is in valid state
    const [elections] = await pool.query(
      "SELECT id, status, start_date, end_date FROM elections WHERE id = ?",
      [electionId],
    );

    if (elections.length === 0) {
      return res.status(404).json({ message: "Election not found" });
    }

    const election = elections[0];

    if (election.status !== "pending" && election.status !== "active") {
      return res
        .status(400)
        .json({ message: "Registration is not open for this election" });
    }

    // Check if user is already registered
    const [registrations] = await pool.query(
      "SELECT id, status FROM voter_registrations WHERE user_id = ? AND election_id = ?",
      [userId, electionId],
    );

    if (registrations.length > 0) {
      return res
        .status(400)
        .json({ message: "You are already registered for this election" });
    }

    // Generate registration token (blind token in production)
    const registrationToken = generateToken();

    // Insert registration
    await pool.query(
      "INSERT INTO voter_registrations (user_id, election_id, registration_token, status) VALUES (?, ?, ?, ?)",
      [userId, electionId, registrationToken, "registered"],
    );

    res.status(201).json({
      message: "Successfully registered for election",
      electionId,
      registrationToken,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/elections/:id/registration-status
// @desc    Check if current user is registered for an election
// @access   Private
router.get("/:id/registration-status", auth, async (req, res) => {
  try {
    const [rows] = await pool.query(
      "SELECT id, status FROM voter_registrations WHERE user_id = ? AND election_id = ?",
      [req.user.id, req.params.id],
    );
    res.json({
      registered: rows.length > 0,
      status: rows.length > 0 ? rows[0].status : null,
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   GET /api/elections/:id/nullifier
// @desc    The caller's nullifier for this election, and the server time.
//          The client signs its vote package over exactly this nullifier and
//          timestamps it with the server time, so a wrong device clock cannot
//          make the package fall outside the accepted range.
// @access  Private
router.get("/:id/nullifier", auth, async (req, res) => {
  const electionId = String(req.params.id);
  if (!/^[1-9][0-9]*$/.test(electionId)) {
    return res.status(400).json({ message: "Invalid election ID" });
  }
  if (NON_VOTING_ROLES.has(req.user.role)) {
    return res
      .status(403)
      .json({ message: "Election administrators cannot vote" });
  }
  try {
    res.json({
      nullifier: deriveNullifier(req.user.id, electionId),
      serverTime: Date.now(),
    });
  } catch (err) {
    console.error("Nullifier derivation failed:", err.message);
    res.status(500).json({ message: "Server error" });
  }
});

// @route   POST /api/elections/:id/vote
// @desc    Cast a vote in an election
// @access  Private
router.post("/:id/vote", auth, voteLimiter, validateVote, async (req, res) => {
  const electionId = String(req.params.id);
  const userId = req.user.id;
  let connection;
  // Ends the transaction and returns the connection to the pool before any
  // audit logging, which needs a pooled connection of its own.
  const finish = async (action) => {
    const conn = connection;
    connection = null;
    try {
      await conn[action]();
    } finally {
      conn.release();
    }
  };
  try {
    if (NON_VOTING_ROLES.has(req.user.role)) {
      return res
        .status(403)
        .json({ message: "Election administrators cannot vote" });
    }

    const {
      encryptedBallot,
      nullifier: clientNullifier,
      signature,
      publicKey,
    } = req.body;
    const timestamp = Number(req.body.timestamp);

    if (
      !encryptedBallot ||
      !clientNullifier ||
      !signature ||
      !publicKey ||
      !Number.isSafeInteger(timestamp)
    ) {
      return res
        .status(400)
        .json({ message: "Please provide encrypted vote package" });
    }

    const now = Date.now();
    if (
      timestamp < now - MAX_TIMESTAMP_AGE_MS ||
      timestamp > now + MAX_TIMESTAMP_SKEW_MS
    ) {
      return res.status(400).json({
        message: "Vote package timestamp is out of range. Please try again.",
      });
    }

    let decoded;
    try {
      decoded = Buffer.from(encryptedBallot, "base64").toString();
    } catch (e) {
      return res.status(400).json({ error: "Invalid ballot encoding" });
    }
    try {
      JSON.parse(decoded);
      return res.status(400).json({ error: "Plaintext ballots not accepted" });
    } catch (e) {
      // Not JSON — it's encrypted, proceed
    }

    // Check if election exists and is open
    const [elections] = await pool.query(
      "SELECT id, status, start_date, end_date FROM elections WHERE id = ?",
      [electionId],
    );

    if (elections.length === 0) {
      return res.status(404).json({ message: "Election not found" });
    }

    const election = elections[0];
    const nowDate = new Date(now);

    if (nowDate > new Date(election.end_date)) {
      return res.status(403).json({
        message: "Voting has closed for this election",
        reason: "The election end date has passed",
      });
    }

    if (
      election.status !== "active" ||
      nowDate < new Date(election.start_date)
    ) {
      return res
        .status(400)
        .json({ message: "Voting is not currently open for this election" });
    }

    // The vote must be signed with the key registered for this account
    const [users] = await pool.query(
      "SELECT public_key FROM users WHERE id = ?",
      [userId],
    );
    if (users.length === 0 || !users[0].public_key) {
      return res
        .status(403)
        .json({ message: "No signing key is registered for this account" });
    }
    if (users[0].public_key !== publicKey) {
      return res.status(400).json({
        message:
          "Vote was not signed with your registered key. Set up this device again from the vote page.",
      });
    }

    // The nullifier is derived by the server, never chosen by the client
    const expectedNullifier = deriveNullifier(userId, electionId);
    if (!nullifiersEqual(clientNullifier, expectedNullifier)) {
      return res.status(400).json({ message: "Invalid vote nullifier" });
    }

    // Verify the voter's signature over the package exactly as the client signed it
    const voteData = {
      encryptedBallot,
      nullifier: clientNullifier,
      electionId: electionId, // string, as signed by the client
      timestamp,
    };
    const isValidSignature = verifyECDSASignature(
      publicKey,
      signature,
      voteData,
    );

    await auditLogger.logSignatureVerification(
      userId,
      electionId,
      isValidSignature,
      {},
      req,
    );

    if (!isValidSignature) {
      return res.status(400).json({ message: "Invalid vote signature" });
    }

    // Record the vote atomically. The registration row lock serialises
    // concurrent requests from the same voter, and the deterministic
    // nullifier + UNIQUE(votes_meta.nullifier_hash) make a second vote
    // impossible even if the lock were bypassed.
    connection = await pool.getConnection();
    await connection.beginTransaction();

    const [registrations] = await connection.query(
      "SELECT id, status FROM voter_registrations WHERE user_id = ? AND election_id = ? FOR UPDATE",
      [userId, electionId],
    );
    let registration = registrations[0] || null;

    if (!registration) {
      try {
        const [insertResult] = await connection.query(
          "INSERT INTO voter_registrations (user_id, election_id, registration_token, status) VALUES (?, ?, ?, ?)",
          [
            userId,
            electionId,
            crypto.randomBytes(32).toString("hex"),
            "registered",
          ],
        );
        registration = { id: insertResult.insertId, status: "registered" };
      } catch (insertErr) {
        if (insertErr.code === "ER_DUP_ENTRY") {
          await finish("rollback");
          return res.status(409).json({
            message: "A vote for this account is already being processed",
          });
        }
        throw insertErr;
      }
    }

    if (registration.status === "voted") {
      await finish("rollback");
      await auditLogger.logDoubleVoteAttempt(
        userId,
        electionId,
        { reason: "User already voted" },
        req,
      );
      return res
        .status(400)
        .json({ message: "You have already voted in this election" });
    }

    if (registration.status === "revoked") {
      await finish("rollback");
      return res
        .status(400)
        .json({ message: "Your registration has been revoked" });
    }

    // Ledger transaction: no voter identity, signed by the vote authority
    const ledgerTx = {
      electionId,
      encryptedBallot,
      nullifier: expectedNullifier,
      timestamp,
    };
    const transactionHash = computeTransactionHash(ledgerTx);
    const authoritySignature = signVoteTransaction(ledgerTx);

    // Submit to the blockchain while holding the lock — fail closed (H-09)
    let receipt;
    try {
      // Shorter than the client default: the row lock and a pooled connection
      // are held while waiting, and a retry after a timeout is safe
      const response = await blockchainApi.post(
        "/vote",
        { ...ledgerTx, authoritySignature },
        { timeout: 5000 },
      );
      receipt = response.data.receipt || {};
    } catch (blockchainError) {
      const status = blockchainError.response?.status;
      const message = String(blockchainError.response?.data?.message || "");
      if (status === 400 && /nullifier has already been used/i.test(message)) {
        // The ledger already holds this voter's vote: an earlier request
        // reached the node but its DB commit failed. Copy the ledger's
        // version into the DB — this request's package is a different one
        // (new timestamp and ciphertext) and is not the vote that counts.
        const onChain = await findLedgerVote(electionId, expectedNullifier);
        if (onChain) {
          await insertIfNew(
            connection,
            "INSERT INTO votes_meta (tx_hash, block_index, election_id, nullifier_hash, encrypted_ballot) VALUES (?, ?, ?, ?, ?)",
            [
              onChain.transactionHash,
              0, // the node does not report which block holds the vote
              electionId,
              expectedNullifier,
              onChain.encryptedBallot,
            ],
          );
        } else {
          console.error(
            `Election ${electionId}: a vote is on the ledger but could not be copied to votes_meta`,
          );
        }
        await connection.query(
          "UPDATE voter_registrations SET status = 'voted' WHERE id = ?",
          [registration.id],
        );
        await finish("commit");
        return res.status(409).json({
          message: "Your vote has already been recorded",
          ...(onChain && {
            receipt: {
              receiptId: receiptIdFor(onChain.transactionHash),
              transactionHash: onChain.transactionHash,
              timestamp: onChain.timestamp,
            },
          }),
        });
      }
      await finish("rollback");
      console.error(
        "Blockchain node rejected or unreachable, vote not recorded:",
        blockchainError.message,
      );
      return res.status(503).json({
        message: "Voting service temporarily unavailable, please retry",
      });
    }

    if (receipt.transactionHash && receipt.transactionHash !== transactionHash) {
      console.error(
        "Transaction hash mismatch between backend and node; using node value",
      );
    }
    const finalTransactionHash = receipt.transactionHash || transactionHash;
    const blockIndex = receipt.blockIndex || 0;

    try {
      // Only what the tally and receipt lookup need — no voter signature or
      // public key, which would link the ballot back to the account
      await connection.query(
        "INSERT INTO votes_meta (tx_hash, block_index, election_id, nullifier_hash, encrypted_ballot) VALUES (?, ?, ?, ?, ?)",
        [
          finalTransactionHash,
          blockIndex,
          electionId,
          expectedNullifier,
          encryptedBallot,
        ],
      );
    } catch (insertErr) {
      if (insertErr.code === "ER_DUP_ENTRY") {
        await connection.query(
          "UPDATE voter_registrations SET status = 'voted' WHERE id = ?",
          [registration.id],
        );
        await finish("commit");
        await auditLogger.logDoubleVoteAttempt(
          userId,
          electionId,
          { reason: "Duplicate nullifier" },
          req,
        );
        return res
          .status(400)
          .json({ message: "You have already voted in this election" });
      }
      throw insertErr;
    }

    await connection.query(
      "UPDATE voter_registrations SET status = 'voted' WHERE id = ?",
      [registration.id],
    );

    await finish("commit");

    // Participation is logged; nothing that links to the ballot is
    await auditLogger.logVote(
      userId,
      electionId,
      true,
      { encryptionUsed: "client-side" },
      req,
    );

    res.json({
      message: "Vote cast successfully",
      receipt: {
        receiptId: receiptIdFor(finalTransactionHash),
        transactionHash: finalTransactionHash,
        blockIndex,
        timestamp: receipt.timestamp || timestamp,
      },
    });

    // Mine the pending vote into a block (L-01) after answering. The node
    // keeps pending votes on disk and the tally mines before it counts.
    mine();
  } catch (err) {
    console.error(err);
    if (connection) {
      await finish("rollback").catch(() => {});
    }

    await auditLogger.logVote(
      req.user?.id,
      req.params.id,
      false,
      { errorType: err.code || "UNKNOWN" },
      req,
    );

    res.status(500).json({ message: "Server error" });
  }
});

module.exports = router;
