// The backend signs ledger vote transactions and every node verifies them.
// The two services keep separate copies of the signing format; if they drift
// apart, every vote is rejected. Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const path = require("node:path");

const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
process.env.VOTE_AUTHORITY_PRIVATE_KEY = privateKey
  .export({ format: "der", type: "pkcs8" })
  .toString("base64");
process.env.VOTE_AUTHORITY_PUBLIC_KEY = publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");

const root = path.resolve(__dirname, "../..");
const backend = require(path.join(root, "services/backend/utils/voteAuthority"));
const node = require(
  path.join(root, "services/blockchain-node/src/core/voteAuthority"),
);

const tx = {
  electionId: "7",
  encryptedBallot: Buffer.from("ballot").toString("base64"),
  nullifier: "ab".repeat(32),
  timestamp: 1765000000000,
};

test("backend and node build the same signed text and hash", () => {
  assert.strictEqual(backend.canonicalVoteTx(tx), node.canonicalVoteTx(tx));
  assert.strictEqual(
    backend.computeTransactionHash(tx),
    node.computeTransactionHash(tx),
  );
});

test("a vote signed by the backend is accepted by the node", () => {
  const authoritySignature = backend.signVoteTransaction(tx);
  assert.strictEqual(
    node.verifyAuthoritySignature({ ...tx, authoritySignature }),
    true,
  );
});

test("the node rejects a vote changed after signing", () => {
  const authoritySignature = backend.signVoteTransaction(tx);
  for (const changed of [
    { electionId: "8" },
    { encryptedBallot: Buffer.from("other").toString("base64") },
    { nullifier: "cd".repeat(32) },
    { timestamp: tx.timestamp + 1 },
  ]) {
    assert.strictEqual(
      node.verifyAuthoritySignature({ ...tx, ...changed, authoritySignature }),
      false,
    );
  }
});
