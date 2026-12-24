// The vote package is built by the REAL browser code
// (services/frontend/src/services/crypto.js) and must be timestamped with the
// server time, never the device clock. A voter whose clock is more than 2
// minutes fast or 15 minutes slow could not vote before.
// Run with: node --test "tests/unit/*.test.js"
const { test, after } = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const path = require("node:path");
const { setupVoteRoute } = require("./vote-route-helpers");
const { buildVotePackage } = require("../helpers/vote-package");
const { testVoterKeyPair } = require("../helpers/test-voter-keys");

const { verifyECDSASignature } = require(path.resolve(__dirname, "../../services/backend/utils/signing"));

const shared = setupVoteRoute();
after(async () => (await shared).close());

const rsa = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});

// Run with the device clock set to `offsetMs` away from real time
async function withDeviceClock(offsetMs, fn) {
  const realNow = Date.now;
  Date.now = () => realNow() + offsetMs;
  const log = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    Date.now = realNow;
    console.log = log;
  }
}

test("the package passes the backend's own checks and carries the server time", async () => {
  const serverTime = Date.now() - 3600 * 1000;
  const nullifier = "a".repeat(64);
  const pkg = await withDeviceClock(2 * 3600 * 1000, () =>
    buildVotePackage({ electionId: 3, candidateId: 7, electionPublicKey: rsa.publicKey, nullifier, serverTime }),
  );

  const { signature, publicKey, ...signed } = pkg;
  assert.strictEqual(verifyECDSASignature(publicKey, signature, signed), true);
  assert.strictEqual(publicKey, testVoterKeyPair("STU00001").publicKeyB64);
  assert.deepStrictEqual(Object.keys(signed).sort(), ["electionId", "encryptedBallot", "nullifier", "timestamp"]);
  assert.strictEqual(signed.nullifier, nullifier);
  assert.strictEqual(signed.electionId, "3");
  assert.strictEqual(signed.timestamp, serverTime);

  const ballot = JSON.parse(
    crypto.privateDecrypt({ key: rsa.privateKey, oaepHash: "sha256" }, Buffer.from(pkg.encryptedBallot, "base64")),
  );
  assert.deepStrictEqual(ballot, { candidateId: 7, timestamp: serverTime, electionId: "3" });
});

test("a package without a server time is refused", async () => {
  const log = console.error;
  console.error = () => {};
  try {
    await assert.rejects(
      buildVotePackage({ electionId: 3, candidateId: 7, electionPublicKey: rsa.publicKey, nullifier: "a".repeat(64), serverTime: NaN }),
      /Vote package creation failed/,
    );
  } finally {
    console.error = log;
  }
});

test("a voter whose device clock is an hour off can vote", async () => {
  const log = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  const ctx = await shared;
  ctx.db.reset();
  ctx.db.state.userPublicKey = testVoterKeyPair("STU00001").publicKeyB64;
  ctx.node.handlers["POST /vote"] = (reply) =>
    reply(200, { receipt: { transactionHash: "c".repeat(64), blockIndex: 1, timestamp: 1 } });
  ctx.node.handlers["POST /mine"] = (reply) => reply(200, { message: "No pending votes" });
  const get = async (route) =>
    (await fetch(`${ctx.base}${route}`, { headers: { "x-auth-token": ctx.token(1) } })).json();

  const before = Date.now();
  const status = await get("/registration-status");
  const issued = await get("/nullifier");
  assert.ok(status.serverTime >= before && status.serverTime <= Date.now());
  assert.ok(issued.serverTime >= before && issued.serverTime <= Date.now());

  for (const offset of [60 * 60 * 1000, -60 * 60 * 1000]) {
    const pkg = await withDeviceClock(offset, () =>
      buildVotePackage({
        electionId: 1,
        candidateId: 7,
        electionPublicKey: rsa.publicKey,
        nullifier: issued.nullifier,
        serverTime: issued.serverTime,
      }),
    );
    const res = await ctx.castVote(1, pkg);
    // The stub database has no registrations, so each request is a first vote
    assert.strictEqual(res.status, 200, JSON.stringify(await res.json()));
  }
  Object.assign(console, log);
});
