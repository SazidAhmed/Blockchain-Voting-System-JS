#!/usr/bin/env node
// Build a client-side vote package for integration tests, mirroring the
// frontend's createVotePackage (services/frontend/src/services/crypto.js).
//
// Usage:
//   node vote-package.js <electionId> <candidateId> <electionPublicKey> <nullifier> [institutionId]
//     Prints {encryptedBallot, nullifier, electionId, timestamp, signature, publicKey}.
//     <nullifier> is the value from GET /api/elections/:id/nullifier.
//     The package is signed with the deterministic TEST key for institutionId
//     (default STU00001), matching what the seed scripts register.
//   node vote-package.js --public-key <institutionId>
//     Prints the base64 SPKI public key to store in users.public_key.
const crypto = require("crypto");
const { testVoterKeyPair } = require("./test-voter-keys");

function canonicalJson(obj) {
  return JSON.stringify(obj, Object.keys(obj).sort());
}

if (process.argv[2] === "--public-key") {
  if (!process.argv[3]) {
    console.error("usage: vote-package.js --public-key <institutionId>");
    process.exit(1);
  }
  process.stdout.write(testVoterKeyPair(process.argv[3]).publicKeyB64);
  process.exit(0);
}

const [, , electionId, candidateId, publicKeyRaw, nullifier, institutionId = "STU00001"] =
  process.argv;
if (!electionId || !candidateId || !publicKeyRaw || !nullifier) {
  console.error(
    "usage: vote-package.js <electionId> <candidateId> <electionPublicKey> <nullifier> [institutionId]",
  );
  process.exit(1);
}

const { privateKey, publicKeyB64 } = testVoterKeyPair(institutionId);

const ballot = {
  candidateId: Number(candidateId),
  timestamp: Date.now(),
  electionId: String(electionId),
};

// Election public key is PEM (or base64 SPKI) — normalize to PEM for publicEncrypt
let encryptKey = publicKeyRaw;
if (!publicKeyRaw.includes("-----BEGIN PUBLIC KEY-----")) {
  const der = Buffer.from(publicKeyRaw, "base64");
  encryptKey = {
    key: der,
    format: "der",
    type: "spki",
  };
}
const encryptedBallot = crypto
  .publicEncrypt(
    {
      key: encryptKey,
      padding: crypto.constants.RSA_PKCS1_OAEP_PADDING,
      oaepHash: "sha256",
    },
    Buffer.from(JSON.stringify(ballot), "utf8"),
  )
  .toString("base64");

const votePackage = {
  encryptedBallot,
  nullifier,
  electionId: String(electionId),
  timestamp: ballot.timestamp,
};

const sign = crypto.createSign("sha256");
sign.update(canonicalJson(votePackage), "utf8");
sign.end();
const signature = sign
  .sign({ key: privateKey, dsaEncoding: "ieee-p1363" })
  .toString("base64");

console.log(
  JSON.stringify({
    ...votePackage,
    signature,
    publicKey: publicKeyB64,
  }),
);
