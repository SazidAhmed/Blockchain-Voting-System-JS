// Chain validation, signing keys and metrics, in one process.
// Run with: node --test "tests/unit/*.test.js"   (needs `npm ci` in services/blockchain-node and services/backend)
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
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), "voting-chain-test-")));
fs.mkdirSync("data");

const root = path.resolve(__dirname, "../..");
const Blockchain = require(path.join(root, "services/blockchain-node/src/core/blockchain"));
const Block = require(path.join(root, "services/blockchain-node/src/core/block"));
const NodeMonitor = require(path.join(root, "services/blockchain-node/src/monitoring/nodeMonitor"));
const PrometheusMetrics = require(
  path.join(root, "services/blockchain-node/src/monitoring/prometheusMetrics"),
);
const { signVoteTransaction } = require(path.join(root, "services/backend/utils/voteAuthority"));

let counter = 0;
function signedVote() {
  const n = ++counter;
  const vote = {
    electionId: "1",
    encryptedBallot: Buffer.from(`ballot-${n}`).toString("base64"),
    nullifier: crypto.createHash("sha256").update(`voter-${n}`).digest("hex"),
    timestamp: Date.now(),
  };
  return { ...vote, authoritySignature: signVoteTransaction(vote) };
}

// A node with its own signing key; every node trusts the keys in `trust`
async function makeNode(nodeId, trust = []) {
  const chain = new Blockchain(nodeId);
  await chain.ready;
  chain.keyPair = await chain.getOrCreateNodeKey();
  chain.registerValidator(nodeId, chain.keyPair.publicKey);
  for (const other of trust) chain.registerValidator(other.nodeId, other.keyPair.publicKey);
  return chain;
}

async function mineVotes(node, count) {
  for (let i = 0; i < count; i++) node.addVoteTransaction(signedVote());
  const { block, pendingSnapshot } = await node.createBlock(node.nodeId);
  block.signBlock(node.keyPair.privateKey);
  assert.ok(await node.addBlock(block));
  await node.commitBlock(block, pendingSnapshot);
  return block;
}

const clone = (chain) => JSON.parse(JSON.stringify(chain));

// Re-mine and re-sign a block after its contents were changed, so only the
// rule under test can reject it
async function reseal(block, key, validator) {
  const fixed = Block.fromJSON(block);
  fixed.nonce = 0;
  await fixed.mineBlock(2);
  fixed.validator = validator;
  fixed.signBlock(key);
  return JSON.parse(JSON.stringify(fixed));
}

test("signatures match those made by the elliptic library", () => {
  const fixtures = [
 {
  "privateKey": "06eaf065c2124ed055fc1bc8ab2e086733d21af6e2dc027904511f08894f5f",
  "publicKey": "04799ce1388067af8c31ba441b0325785d1313b7aa039d3194f8ca6abeac7ef687a997dece48e381e5eb774dc5b5b81a8e2958ab04327ff2608692bc39d2d9931f",
  "hash": "92bda93ed944aaa0a19910aea07e62457086760edd481e13ec0c81cbdfae22d9",
  "signature": "cAMf0p0oyhyXgthtkZX4LtM6LqNVAM2iXUi8b4R3a3JWuq0I+tQCWcGutFEEsBsLSfhu1iBuN3l2urql83/kcA=="
 },
 {
  "privateKey": "44568f2d255d215ee306d4b8b33c6ad165608f2795537c97ade5fdf5543d1d",
  "publicKey": "04029463f66d34849fc3a9b37e829c97e08a1773fc46c82594c8ed6f0122d57654d9564f56d72ee7f2159941398e22f0f344187aac72c8dec7831d607fea3bb0af",
  "hash": "d723410d96f441b2143ffca7cf57e731c2a1a5f6ad227984c7efb2566bf8c746",
  "signature": "8K3xdWCZmrnlBVT1LnA0VKY/Pmlqu1sG8vdhjBTHMgiT6G1XbkdlzG97j3UCF5AP4wGoSfZthJ1mXl9QVaAXIg=="
 },
 {
  "privateKey": "2a6f58a4a0ee5a3a43ea967427f0f9968344d60977344da89efb9d93f24e0dec",
  "publicKey": "04a7835382278043ed2d112fc8796c24bae52ba56fac4643ffc898745513035431b99567329dee9e282c9f216075dc46736fa60be25877b9e5321513678863e60e",
  "hash": "2e2bb03826fc0f48caa41b5cdfb140af5618ab78b2b83d188034797264e67834",
  "signature": "Zsst47LsB/qHYaI0npoU/ww4Pf64qMmz72CrvGJAVJjOT6qMHDqvKfDPrGuOxNT0NO6CV/n4AQJeCjt1E1dpig=="
 }
];
  for (const f of fixtures) {
    const block = Object.assign(Object.create(Block.prototype), { hash: f.hash, signature: f.signature });
    assert.ok(block.verifySignature(f.publicKey), "elliptic signature verifies");
    assert.strictEqual(Block.publicKeyFor(f.privateKey), f.publicKey, "short private key is padded");
    const mine = Object.assign(Object.create(Block.prototype), { hash: f.hash });
    mine.signBlock(f.privateKey);
    assert.strictEqual(Buffer.from(mine.signature, "base64").length, 64);
    assert.ok(mine.verifySignature(f.publicKey));
    mine.hash = f.hash.replace(/.$/, "0");
    assert.ok(!mine.verifySignature(f.publicKey), "changed hash fails");
  }
});

test("a long chain validates quickly", async () => {
  const a = await makeNode("speed-a");
  const chain = [a.chain[0]];
  for (let i = 1; i <= 300; i++) {
    const b = new Block(i, chain[i - 1].timestamp + 1, { transactions: [] }, chain[i - 1].hash);
    await b.mineBlock(2);
    b.validator = "speed-a";
    b.signBlock(a.keyPair.privateKey);
    chain.push(b);
  }
  const start = Date.now();
  assert.strictEqual(a.validateChain(chain), null);
  assert.ok(Date.now() - start < 1000, `took ${Date.now() - start} ms`);
});

test("a longer valid chain is accepted, bad ones are rejected", async () => {
  const a = await makeNode("a");
  const b = await makeNode("b", [a]);
  await mineVotes(a, 2);
  await mineVotes(a, 2);
  const good = clone(a.chain);

  // shorter chain
  assert.strictEqual((await b.replaceChain(good.slice(0, 2))).accepted, true, "valid and longer than genesis");
  assert.strictEqual((await b.replaceChain(good.slice(0, 2))).reason, "not longer than local chain");
  assert.strictEqual((await b.replaceChain(good.slice(0, 1))).reason, "not longer than local chain");

  // forged chain: a block signed by a key nobody trusts
  const mallory = await makeNode("mallory");
  const forged = clone(good);
  forged[2] = await reseal(forged[2], mallory.keyPair.privateKey, "a");
  const c = await makeNode("c", [a]);
  assert.match((await c.replaceChain(forged)).reason, /invalid validator signature/);

  // tampered vote
  const tampered = clone(good);
  tampered[1].data.transactions[0].encryptedBallot = Buffer.from("changed").toString("base64");
  tampered[1] = await reseal(tampered[1], a.keyPair.privateKey, "a");
  assert.match((await c.replaceChain(tampered)).reason, /invalid vote transaction/);

  assert.strictEqual((await c.replaceChain(good)).accepted, true);
  assert.strictEqual(c.chain.length, 3);
});

test("a chain that drops votes we hold is rejected", async () => {
  const a = await makeNode("drop-a");
  const b = await makeNode("drop-b", [a]);
  await mineVotes(b, 1);
  await mineVotes(a, 1);
  await mineVotes(a, 1);
  const result = await b.replaceChain(clone(a.chain));
  assert.strictEqual(result.accepted, false);
  assert.strictEqual(result.reason, "replacement would drop recorded votes");
  assert.strictEqual(b.chain.length, 2);
});

test("NODE_PRIVATE_KEY is used only when the database holds no key", async () => {
  const env = crypto.randomBytes(32).toString("hex");
  process.env.NODE_PRIVATE_KEY = env;
  try {
    const first = new Blockchain("key-env");
    const kp = await first.getOrCreateNodeKey();
    assert.strictEqual(kp.privateKey, env);
    assert.strictEqual(kp.publicKey, Block.publicKeyFor(env));

    // a stored key wins, with a warning
    process.env.NODE_PRIVATE_KEY = crypto.randomBytes(32).toString("hex");
    const warnings = [];
    const warn = console.warn;
    console.warn = (m) => warnings.push(String(m));
    const again = await first.getOrCreateNodeKey();
    console.warn = warn;
    assert.strictEqual(again.privateKey, env);
    assert.strictEqual(warnings.length, 1);
    assert.ok(!warnings[0].includes(env) && !warnings[0].includes(process.env.NODE_PRIVATE_KEY));

    for (const bad of ["zz", "ab".repeat(31), "00".repeat(32), "ab".repeat(33)]) {
      process.env.NODE_PRIVATE_KEY = bad;
      assert.throws(() => Blockchain.nodePrivateKeyFromEnv(), /NODE_PRIVATE_KEY is invalid/);
    }
  } finally {
    delete process.env.NODE_PRIVATE_KEY;
  }
});

test("metrics read the chain height and pool size from the chain", async () => {
  const node = await makeNode("metrics");
  const metrics = new PrometheusMetrics("metrics", "validator", node);
  const value = (name) => Number(new RegExp(`^${name}\\{[^}]*\\} (\\d+)`, "m").exec(metrics.generateMetrics())[1]);
  assert.strictEqual(value("blockchain_chain_height"), 1);
  node.addVoteTransaction(signedVote());
  assert.strictEqual(value("blockchain_transaction_pool_size"), 1);
  await mineVotes(node, 1);
  assert.strictEqual(value("blockchain_chain_height"), 2);
  assert.strictEqual(value("blockchain_transaction_pool_size"), 0);
});

// Peers' clocks may run up to 2 minutes ahead (the chain's own limit)
test("a block 90 s ahead of our clock is accepted, one 3 min ahead refused", async () => {
  const node = await makeNode("clock");
  const previous = node.getLatestBlock();
  const withTimestamp = async (timestamp) => {
    const block = new Block(previous.index + 1, timestamp, { transactions: [] }, previous.hash);
    await block.mineBlock(node.difficulty);
    block.validator = node.nodeId;
    block.signBlock(node.keyPair.privateKey);
    return block;
  };
  assert.strictEqual(node.validateBlock(await withTimestamp(Date.now() + 90_000), previous, new Set()), null);
  assert.match(
    node.validateBlock(await withTimestamp(Date.now() + 180_000), previous, new Set()),
    /invalid timestamp/,
  );
});

test("average block time is the mean gap between consecutive blocks", () => {
  const monitor = new NodeMonitor("timing");
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    for (const offset of [0, 2000, 6000]) {
      now = 1_000_000 + offset;
      monitor.recordBlockProduced();
    }
  } finally {
    Date.now = realNow;
  }
  const peers = { getStats: () => ({ totalPeers: 0, healthyPeers: 0, unhealthyPeers: 0, peers: [] }) };
  assert.strictEqual(monitor.getNodeStatus().averageBlockTime, 3000);
  assert.strictEqual(monitor.getNetworkStatus(peers, null).averageBlockTime, 3000);
});

test("a known validator's key cannot be changed", async () => {
  const node = new Blockchain("tofu");
  await node.ready;
  const [first, second] = [Block.generateKeyPair(), Block.generateKeyPair()];
  assert.strictEqual(node.registerValidator("node2", first.publicKey), true);
  assert.strictEqual(node.registerValidator("node2", second.publicKey), false);
  assert.strictEqual(node.validators.get("node2"), first.publicKey);
});

test("with TRUSTED_VALIDATORS only the pinned key is accepted", async () => {
  const [pinned, other] = [Block.generateKeyPair(), Block.generateKeyPair()];
  process.env.TRUSTED_VALIDATORS = `node2=${pinned.publicKey}`;
  let node;
  try {
    node = new Blockchain("pins");
  } finally {
    delete process.env.TRUSTED_VALIDATORS;
  }
  await node.ready;
  assert.strictEqual(node.registerValidator("node2", other.publicKey), false, "wrong key, first use");
  assert.strictEqual(node.registerValidator("node3", other.publicKey), false, "not pinned");
  assert.strictEqual(node.validators.size, 0);
  assert.strictEqual(node.registerValidator("node2", pinned.publicKey), true);
});

// The merkle root is part of the block hash: if either changes for the same
// content, every ledger already on disk becomes invalid
test("merkle root and block hash of a fixed block do not change", () => {
  const transactions = [1, 2, 3, 4, 5].map((n) => ({
    type: "VOTE",
    electionId: "1",
    encryptedBallot: `ballot-${n}`,
    nullifier: String(n).repeat(64),
    timestamp: 1735689600000 + n,
    authoritySignature: `sig-${n}`,
    transactionHash: "abcde"[n - 1].repeat(64),
  }));
  const block = new Block(1, 1735689700000, { transactions }, "0".repeat(64));
  assert.strictEqual(block.merkleRoot, "1bf45b69304874da954b339e16bff17e4e3ebc4ce045270a76b5b58cf639bdeb");
  assert.strictEqual(block.hash, "a7507f7ae44f1979224be29487fafbb78dc4413e26acb850a3c06b41d177cb39");
  assert.strictEqual(Block.genesis().hash, "6614554d669297ba3460cae286c1cb8aff5458b458530b4ef97e600265b8c453");
});
