// Counting rules for ledger votes. Kept free of database and network code so
// the rules can be unit-tested (tests/unit/ballot-count.test.js).
const crypto = require("crypto");
const { canonicalVoteTx } = require("../utils/voteAuthority");

const YIELD_EVERY = 200;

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

// A ledger vote counts only if it carries a valid vote-authority signature,
// is the first one for its nullifier, decrypts with the election key, names
// this election and names one of this election's candidates.
// candidateIds: Set of candidate IDs as strings.
// It yields to the event loop every YIELD_EVERY ballots so a large tally does
// not stall other requests.
async function countBallots(ledgerVotes, privateKey, electionId, candidateIds) {
  const tally = {};
  const seen = new Set();
  let counted = 0;
  let invalid = 0;
  let rejectedSignatures = 0;
  let duplicates = 0;

  let processed = 0;
  for (const tx of ledgerVotes) {
    if (++processed % YIELD_EVERY === 0) {
      await new Promise((resolve) => setImmediate(resolve));
    }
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
      if (String(ballot.electionId) !== String(electionId) || !candidateIds.has(cid)) {
        invalid++;
        continue;
      }
      tally[cid] = (tally[cid] || 0) + 1;
      counted++;
    } catch {
      invalid++;
    }
  }

  return {
    tally,
    counted,
    invalid,
    rejectedSignatures,
    duplicates,
    uniqueNullifiers: seen.size,
  };
}

module.exports = { countBallots };
