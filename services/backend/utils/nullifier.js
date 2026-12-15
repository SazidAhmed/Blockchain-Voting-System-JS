const crypto = require("crypto");

// Server-derived nullifier: one deterministic value per (voter, election).
//
// The client can no longer choose its nullifier, so the UNIQUE constraint on
// votes_meta.nullifier_hash (and the node's nullifier set) enforce
// one-person-one-vote even under concurrent requests. Without NULLIFIER_SECRET
// the value cannot be linked back to a user ID.
function deriveNullifier(userId, electionId) {
  const secret = process.env.NULLIFIER_SECRET;
  if (!secret) throw new Error("NULLIFIER_SECRET is not configured");
  return crypto
    .createHmac("sha256", secret)
    .update(`vote-nullifier:v1:${String(electionId)}:${String(userId)}`, "utf8")
    .digest("hex");
}

function nullifiersEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

module.exports = { deriveNullifier, nullifiersEqual };
