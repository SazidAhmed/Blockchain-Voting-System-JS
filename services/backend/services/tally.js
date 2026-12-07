// Tally an election from the blockchain ledger, not from MySQL.
//
// Previously results were decrypted from votes_meta, a table any DB writer
// can edit, so the ledger never influenced the outcome. Now:
//   - ballots come from the node's ledger view of the election;
//   - each vote's vote-authority signature is re-verified here;
//   - one ballot per nullifier;
//   - a ballot counts only if it decrypts, names this election and names one
//     of this election's candidates;
//   - the ledger count is compared with votes_meta and reported.
const crypto = require("crypto");
const axios = require("axios");
const { pool } = require("../config/db");
const { unwrapElectionKey } = require("../utils/electionKeys");
const { canonicalVoteTx } = require("../utils/voteAuthority");

const node = axios.create({
  baseURL: process.env.BLOCKCHAIN_NODE_URL,
  timeout: 10000,
  headers: process.env.BLOCKCHAIN_API_KEY
    ? { "x-api-key": process.env.BLOCKCHAIN_API_KEY }
    : {},
});

let authorityPublicKey = null;
function getAuthorityPublicKey() {
  if (!authorityPublicKey) {
    const priv = crypto.createPrivateKey({
      key: Buffer.from(process.env.VOTE_AUTHORITY_PRIVATE_KEY || "", "base64"),
      format: "der",
      type: "pkcs8",
    });
    authorityPublicKey = crypto.createPublicKey(priv);
  }
  return authorityPublicKey;
}

function authoritySignatureValid(tx) {
  try {
    return crypto.verify(
      "sha256",
      Buffer.from(canonicalVoteTx(tx), "utf8"),
      { key: getAuthorityPublicKey(), dsaEncoding: "ieee-p1363" },
      Buffer.from(String(tx.authoritySignature || ""), "base64"),
    );
  } catch {
    return false;
  }
}

// One entry per election: { at, ledgerCount, result }.
// - Within FRESH_MS the result is returned without calling the node, so a
//   busy results page costs one node round trip per 30 s, not one per viewer.
// - After that the node is asked again, but ballots are decrypted again only
//   if the number of votes on the ledger changed.
const FRESH_MS = 30 * 1000;
const cache = new Map();
// Requests that arrive while a tally is being computed share that one run
const inFlight = new Map();

// election: row with id and tally_key. candidates: [{ id, ... }]
async function computeElectionTally(election, candidates) {
  const key = String(election.id);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.at < FRESH_MS) return cached.result;

  if (!inFlight.has(key)) {
    inFlight.set(
      key,
      tallyFromLedger(election, candidates).finally(() => inFlight.delete(key)),
    );
  }
  return inFlight.get(key);
}

async function tallyFromLedger(election, candidates) {
  const key = String(election.id);

  // Votes are counted from mined blocks only. Mine anything still waiting
  // (e.g. the last vote, if its auto-mine failed) so it is not left out.
  await node
    .post("/mine")
    .catch((err) => console.error("Pre-tally mine failed:", err.message));

  const { data } = await node.get(
    `/elections/${encodeURIComponent(String(election.id))}/results`,
  );
  const ledgerVotes = Array.isArray(data.votes) ? data.votes : [];

  const cached = cache.get(key);
  if (cached && cached.ledgerCount === ledgerVotes.length) {
    cached.at = Date.now();
    return cached.result;
  }

  const privateKey = unwrapElectionKey(election.tally_key);
  if (!privateKey) throw new Error("Election has no tally key");

  const candidateIds = new Set(candidates.map((c) => String(c.id)));
  const tally = {};
  const seen = new Set();
  let counted = 0;
  let invalid = 0;
  let rejectedSignatures = 0;
  let duplicates = 0;

  for (const tx of ledgerVotes) {
    if (!authoritySignatureValid(tx)) {
      rejectedSignatures++;
      continue;
    }
    if (seen.has(tx.nullifier)) {
      duplicates++;
      continue;
    }
    seen.add(tx.nullifier);
    try {
      const ballot = JSON.parse(
        crypto
          .privateDecrypt(
            { key: privateKey, oaepHash: "sha256" },
            Buffer.from(tx.encryptedBallot, "base64"),
          )
          .toString("utf8"),
      );
      const cid = String(ballot.candidateId);
      if (String(ballot.electionId) !== String(election.id) || !candidateIds.has(cid)) {
        invalid++;
        continue;
      }
      tally[cid] = (tally[cid] || 0) + 1;
      counted++;
    } catch {
      invalid++;
    }
  }

  const [[{ recorded }]] = await pool.query(
    "SELECT COUNT(*) AS recorded FROM votes_meta WHERE election_id = ?",
    [election.id],
  );

  const result = {
    tally,
    totalVotes: counted,
    integrity: {
      source: "blockchain",
      ledgerVotes: seen.size,
      recordedVotes: Number(recorded),
      consistent: seen.size === Number(recorded) && rejectedSignatures === 0 && duplicates === 0,
      invalidBallots: invalid,
      rejectedSignatures,
      duplicateNullifiers: duplicates,
    },
  };
  if (!result.integrity.consistent) {
    console.error(
      `TALLY INTEGRITY WARNING for election #${election.id}:`,
      JSON.stringify(result.integrity),
    );
  }
  cache.set(key, {
    at: Date.now(),
    ledgerCount: ledgerVotes.length,
    result,
  });
  return result;
}

module.exports = { computeElectionTally };
