// Run with: node --test tests/unit/
// Needs `npm ci` in services/blockchain-node (LevelDB). No Docker required.
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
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

// The node stores its data under ./data/<nodeId>, relative to the working dir
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "voting-node-test-")));
fs.mkdirSync("data");

const root = path.resolve(__dirname, "../..");
const Blockchain = require(
  path.join(root, "services/blockchain-node/src/core/blockchain"),
);
const { signVoteTransaction } = require(
  path.join(root, "services/backend/utils/voteAuthority"),
);

function signedVote(electionId, n) {
  const vote = {
    electionId: String(electionId),
    encryptedBallot: Buffer.from(`ballot-${n}`).toString("base64"),
    nullifier: crypto.createHash("sha256").update(`voter-${n}`).digest("hex"),
    timestamp: Date.now(),
  };
  return { ...vote, authoritySignature: signVoteTransaction(vote) };
}

async function open(nodeId) {
  const chain = new Blockchain(nodeId);
  await chain.ready;
  const keyPair = await chain.getOrCreateNodeKey();
  chain.registerValidator(nodeId, keyPair.publicKey);
  return { chain, keyPair };
}

async function mine({ chain, keyPair }, nodeId) {
  const { block, pendingSnapshot } = await chain.createBlock(nodeId);
  block.signBlock(keyPair.privateKey);
  assert.strictEqual(await chain.addBlock(block), true);
  await chain.commitBlock(block, pendingSnapshot);
}

test("a pending vote survives a node restart and is then mined", async () => {
  const vote = signedVote(1, 1);

  let node = await open("restart-node");
  node.chain.addVoteTransaction(vote);
  await node.chain.savePending();
  await node.chain.db.close();

  node = await open("restart-node");
  assert.strictEqual(node.chain.pendingTransactions.length, 1);
  assert.ok(node.chain.isNullifierUsed(vote.nullifier));
  assert.throws(() => node.chain.addVoteTransaction(vote), /already been used/);

  await mine(node, "restart-node");
  assert.strictEqual(node.chain.pendingTransactions.length, 0);
  await node.chain.db.close();

  node = await open("restart-node");
  assert.strictEqual(node.chain.chain.length, 2);
  assert.strictEqual(node.chain.pendingTransactions.length, 0);
  assert.strictEqual(node.chain.getElectionVotes("1").length, 1);
  assert.ok(node.chain.isChainValid());
  await node.chain.db.close();
});
