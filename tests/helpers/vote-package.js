#!/usr/bin/env node
// Build a client-side vote package for integration tests with the REAL
// browser code (services/frontend/src/services/crypto.js), so the tests
// exercise what voters actually send.
//
// Usage:
//   node vote-package.js <electionId> <candidateId> <electionPublicKey> <nullifier> <serverTime> [institutionId]
//     Prints {encryptedBallot, nullifier, electionId, timestamp, signature, publicKey}.
//     <nullifier> and <serverTime> come from GET /api/elections/:id/nullifier.
//     The package is signed with the deterministic TEST key for institutionId
//     (default STU00001), matching what the seed scripts register.
//   node vote-package.js --public-key <institutionId>
//     Prints the base64 SPKI public key to store in users.public_key.
const path = require("path");
const { pathToFileURL } = require("url");
const { testVoterKeyPair } = require("./test-voter-keys");

const CRYPTO_SERVICE = path.resolve(
  __dirname,
  "../../services/frontend/src/services/crypto.js",
);

// The browser module expects a window; Node provides the same Web Crypto
async function loadCryptoService() {
  globalThis.window = globalThis.window || { crypto: globalThis.crypto };
  return (await import(pathToFileURL(CRYPTO_SERVICE))).default;
}

// Same shape as the keys the browser holds: {signing: {privateKey, publicKey}}
async function testVoterKeys(institutionId) {
  const { privateKey } = testVoterKeyPair(institutionId);
  const jwk = privateKey.export({ format: "jwk" });
  const { d, ...publicJwk } = jwk;
  const alg = { name: "ECDSA", namedCurve: "P-256" };
  const subtle = globalThis.crypto.subtle;
  return {
    signing: {
      privateKey: await subtle.importKey("jwk", jwk, alg, true, ["sign"]),
      publicKey: await subtle.importKey("jwk", publicJwk, alg, true, ["verify"]),
    },
  };
}

async function buildVotePackage({
  electionId,
  candidateId,
  electionPublicKey,
  nullifier,
  serverTime,
  institutionId = "STU00001",
}) {
  const cryptoService = await loadCryptoService();
  return cryptoService.createVotePackage(
    { candidateId: Number(candidateId) },
    String(electionId),
    await testVoterKeys(institutionId),
    electionPublicKey,
    nullifier,
    Number(serverTime),
  );
}

module.exports = { buildVotePackage };

if (require.main === module) {
  const [, , electionId, candidateId, electionPublicKey, nullifier, serverTime, institutionId] =
    process.argv;
  if (electionId === "--public-key") {
    if (!candidateId) {
      console.error("usage: vote-package.js --public-key <institutionId>");
      process.exit(1);
    }
    process.stdout.write(testVoterKeyPair(candidateId).publicKeyB64);
  } else if (!electionId || !candidateId || !electionPublicKey || !nullifier || !serverTime) {
    console.error(
      "usage: vote-package.js <electionId> <candidateId> <electionPublicKey> <nullifier> <serverTime> [institutionId]",
    );
    process.exit(1);
  } else {
    // The browser code logs progress; keep stdout to the JSON only
    console.log = console.error;
    buildVotePackage({ electionId, candidateId, electionPublicKey, nullifier, serverTime, institutionId })
      .then((pkg) => process.stdout.write(JSON.stringify(pkg) + "\n"))
      .catch((err) => {
        console.error(err.message);
        process.exit(1);
      });
  }
}
