const crypto = require("crypto");

// Verifies the backend's vote-authority signature on ledger vote transactions.
// VOTE_AUTHORITY_PUBLIC_KEY is base64 SPKI DER (P-256).
//
// The canonical string MUST stay identical to
// services/backend/utils/voteAuthority.js.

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

function loadPublicKey() {
  if (cachedKey) return cachedKey;
  const b64 = process.env.VOTE_AUTHORITY_PUBLIC_KEY || "";
  if (!b64) throw new Error("VOTE_AUTHORITY_PUBLIC_KEY is not configured");
  const key = crypto.createPublicKey({
    key: Buffer.from(b64, "base64"),
    format: "der",
    type: "spki",
  });
  if (
    key.asymmetricKeyType !== "ec" ||
    key.asymmetricKeyDetails?.namedCurve !== "prime256v1"
  ) {
    throw new Error("VOTE_AUTHORITY_PUBLIC_KEY must be an EC P-256 key");
  }
  cachedKey = key;
  return key;
}

function assertConfigured() {
  loadPublicKey();
}

function verifyAuthoritySignature(tx) {
  if (!tx || typeof tx.authoritySignature !== "string") return false;
  try {
    return crypto.verify(
      "sha256",
      Buffer.from(canonicalVoteTx(tx), "utf8"),
      { key: loadPublicKey(), dsaEncoding: "ieee-p1363" },
      Buffer.from(tx.authoritySignature, "base64"),
    );
  } catch {
    return false;
  }
}

// Same formula as POST /vote and the backend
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
  verifyAuthoritySignature,
  computeTransactionHash,
  assertConfigured,
};
