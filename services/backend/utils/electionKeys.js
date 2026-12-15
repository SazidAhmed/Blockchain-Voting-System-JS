const { encryptTally, decryptTally } = require("./tallyEncryption");

// Election private keys (elections.tally_key) are stored encrypted with
// TALLY_KEY_ENCRYPTION_KEY (AES-256-GCM, 64 hex chars), so a database dump or
// backup alone cannot decrypt ballots. Keys created before this change are
// plaintext PEM and are still readable (wrap them with
// scripts/wrap-election-keys.js).

const PREFIX = "enc:v1:";

function encryptionKey() {
  const hex = process.env.TALLY_KEY_ENCRYPTION_KEY || "";
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) {
    throw new Error("TALLY_KEY_ENCRYPTION_KEY must be 64 hex characters");
  }
  return hex;
}

function wrapElectionKey(privateKeyPem) {
  return PREFIX + encryptTally(privateKeyPem, encryptionKey());
}

function isWrapped(stored) {
  return typeof stored === "string" && stored.startsWith(PREFIX);
}

let warnedLegacy = false;

// Returns the PEM private key, or null if none is stored
function unwrapElectionKey(stored) {
  if (!stored) return null;
  if (isWrapped(stored)) {
    return decryptTally(stored.slice(PREFIX.length), encryptionKey());
  }
  if (!warnedLegacy) {
    warnedLegacy = true;
    console.warn(
      "WARNING: plaintext election private key found in the database; run scripts/wrap-election-keys.js",
    );
  }
  return stored;
}

module.exports = { wrapElectionKey, unwrapElectionKey, isWrapped };
