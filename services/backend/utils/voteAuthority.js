const crypto = require("crypto");

// The backend is the vote authority: after it has authenticated the voter,
// checked eligibility, and verified the voter's own ECDSA signature, it signs
// the ledger transaction with VOTE_AUTHORITY_PRIVATE_KEY (base64 PKCS#8 DER,
// P-256). Nodes accept only vote transactions carrying a valid authority
// signature, so the ledger needs no voter identity (no user ID, no voter
// public key) and a leaked node API key cannot inject votes.
//
// The canonical string MUST stay identical to
// services/blockchain-node/src/core/voteAuthority.js.

const DOMAIN = "vote-authority:v1:";

function canonicalVoteTx({ electionId, encryptedBallot, nullifier, timestamp }) {
  return (
    DOMAIN +
    JSON.stringify({
      electionId: String(electionId),
      encryptedBallot: String(encryptedBallot),
      nullifier: String(nullifier),
      timestamp: Number(timestamp),
    })
  );
}

let cachedKey = null;

function loadPrivateKey() {
  if (cachedKey) return cachedKey;
  const b64 = process.env.VOTE_AUTHORITY_PRIVATE_KEY || "";
  if (!b64) throw new Error("VOTE_AUTHORITY_PRIVATE_KEY is not configured");
  const key = crypto.createPrivateKey({
    key: Buffer.from(b64, "base64"),
    format: "der",
    type: "pkcs8",
  });
  if (key.asymmetricKeyType !== "ec") {
    throw new Error("VOTE_AUTHORITY_PRIVATE_KEY must be an EC P-256 key");
  }
  cachedKey = key;
  return key;
}

// Throws if the configured key is missing or unusable (used at startup)
function assertConfigured() {
  loadPrivateKey();
}

function signVoteTransaction(tx) {
  return crypto
    .sign("sha256", Buffer.from(canonicalVoteTx(tx), "utf8"), {
      key: loadPrivateKey(),
      dsaEncoding: "ieee-p1363",
    })
    .toString("base64");
}

// Same formula as the node (src/routes/votes.js) so both sides agree on the hash
function computeTransactionHash({ electionId, nullifier, encryptedBallot, timestamp }) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        electionId: String(electionId),
        nullifier,
        encryptedBallot,
        timestamp,
      }),
      "utf8",
    )
    .digest("hex");
}

module.exports = {
  canonicalVoteTx,
  signVoteTransaction,
  computeTransactionHash,
  assertConfigured,
};
