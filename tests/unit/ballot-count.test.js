// The tally decides the election result. These are the rules a ledger vote
// must pass to be counted. Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const path = require("node:path");

const authority = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
process.env.VOTE_AUTHORITY_PRIVATE_KEY = authority.privateKey
  .export({ format: "der", type: "pkcs8" })
  .toString("base64");

const root = path.resolve(__dirname, "../..");
const { signVoteTransaction } = require(
  path.join(root, "services/backend/utils/voteAuthority"),
);
const { countBallots } = require(
  path.join(root, "services/backend/services/ballotCount"),
);

const election = crypto.generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
const ELECTION_ID = 7;
const CANDIDATES = new Set(["1", "2"]);

let voter = 0;
function vote(ballot, { nullifier } = {}) {
  voter++;
  const tx = {
    electionId: String(ELECTION_ID),
    encryptedBallot: crypto
      .publicEncrypt(
        { key: election.publicKey, oaepHash: "sha256" },
        Buffer.from(JSON.stringify(ballot)),
      )
      .toString("base64"),
    nullifier: nullifier || voter.toString(16).padStart(64, "0"),
    timestamp: 1765000000000 + voter,
  };
  return { ...tx, authoritySignature: signVoteTransaction(tx) };
}

const count = (votes) =>
  countBallots(votes, election.privateKey, ELECTION_ID, CANDIDATES);

test("valid ballots are counted per candidate", async () => {
  const r = await count([
    vote({ candidateId: 1, electionId: "7" }),
    vote({ candidateId: 2, electionId: "7" }),
    vote({ candidateId: 2, electionId: 7 }),
  ]);
  assert.deepStrictEqual(r.tally, { 1: 1, 2: 2 });
  assert.strictEqual(r.counted, 3);
  assert.strictEqual(r.invalid + r.rejectedSignatures + r.duplicates, 0);
});

test("a second vote with the same nullifier is not counted", async () => {
  const first = vote({ candidateId: 1, electionId: "7" });
  const second = vote(
    { candidateId: 2, electionId: "7" },
    { nullifier: first.nullifier },
  );
  const r = await count([first, second]);
  assert.deepStrictEqual(r.tally, { 1: 1 });
  assert.strictEqual(r.duplicates, 1);
  assert.strictEqual(r.uniqueNullifiers, 1);
});

test("a vote changed after the authority signed it is not counted", async () => {
  const forged = {
    ...vote({ candidateId: 1, electionId: "7" }),
    encryptedBallot: vote({ candidateId: 2, electionId: "7" }).encryptedBallot,
  };
  const r = await count([forged]);
  assert.deepStrictEqual(r.tally, {});
  assert.strictEqual(r.rejectedSignatures, 1);
});

test("ballots for another election, an unknown candidate or garbage are invalid", async () => {
  const garbage = vote({ candidateId: 1, electionId: "7" });
  garbage.encryptedBallot = Buffer.from("not a ciphertext").toString("base64");
  garbage.authoritySignature = signVoteTransaction(garbage);

  const r = await count([
    vote({ candidateId: 1, electionId: "8" }),
    vote({ candidateId: 99, electionId: "7" }),
    garbage,
  ]);
  assert.deepStrictEqual(r.tally, {});
  assert.strictEqual(r.counted, 0);
  assert.strictEqual(r.invalid, 3);
});

test("a large batch is counted completely and yields to the event loop", async () => {
  const votes = Array.from({ length: 450 }, () => vote({ candidateId: 1, electionId: "7" }));
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  const r = await count(votes);
  clearInterval(timer);
  assert.strictEqual(r.counted, 450);
  assert.ok(ticks > 0, "other work ran while counting");
});
