// The repair path of POST /elections/:id/vote: the node says "nullifier has
// already been used" because an earlier request reached the ledger but its
// database commit failed. The ledger's version of the vote must be copied to
// votes_meta, the voter marked as voted, and the connection returned.
// Run with: node --test "tests/unit/*.test.js"
const { test, after } = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const { setupVoteRoute, until } = require("./vote-route-helpers");

const LEDGER_HASH = "ab".repeat(32);

// The route module keeps one node URL, so both tests share one setup
const shared = setupVoteRoute();
after(async () => (await shared).close());

async function setup(t, results) {
  const ctx = await shared;
  const log = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = log;
  });
  ctx.db.reset();
  ctx.node.handlers["POST /vote"] = (reply) =>
    reply(400, { message: "Vote nullifier has already been used" });
  ctx.node.handlers["POST /mine"] = (reply) => reply(200, { message: "No pending votes" });
  ctx.node.handlers["GET /elections/:id/results"] = results;
  return ctx;
}

test("repair: the ledger's vote is stored, not the new request's", async (t) => {
  let ctx;
  ctx = await setup(t, (reply) =>
    reply(200, {
      votes: [
        { nullifier: "0".repeat(64), transactionHash: "ff".repeat(32), encryptedBallot: "OTHER", timestamp: 1 },
        {
          nullifier: ctx.expectedNullifier(1),
          transactionHash: LEDGER_HASH,
          encryptedBallot: "LEDGER_BALLOT",
          timestamp: 123,
        },
      ],
    }),
  );
  const res = await ctx.castVote(1, ctx.votePackage(1, "REQUEST_BALLOT"));
  const body = await res.json();

  assert.strictEqual(res.status, 409);
  assert.strictEqual(body.message, "Your vote has already been recorded");
  assert.deepStrictEqual(body.receipt, {
    receiptId: crypto.createHash("sha256").update(LEDGER_HASH).digest("hex").slice(0, 16),
    transactionHash: LEDGER_HASH,
    timestamp: 123,
  });

  const { writes, commits, rollbacks } = ctx.db.state;
  const meta = writes.filter((w) => /INSERT INTO votes_meta/.test(w.sql));
  assert.strictEqual(meta.length, 1);
  assert.deepStrictEqual(meta[0].params, [LEDGER_HASH, 0, "1", ctx.expectedNullifier(1), "LEDGER_BALLOT"]);
  const voted = writes.filter((w) => /UPDATE voter_registrations SET status = 'voted'/.test(w.sql));
  assert.strictEqual(voted.length, 1);
  assert.deepStrictEqual(voted[0].params, [7]);
  assert.strictEqual(commits, 1);
  assert.strictEqual(rollbacks, 0);
  await until(() => ctx.db.state.released === ctx.db.state.opened, "all connections released");
});

test("repair: a vote that cannot be read back still marks the voter as voted", async (t) => {
  const ctx = await setup(t, (reply) => reply(500, { message: "node down" }));
  const res = await ctx.castVote(2, ctx.votePackage(2));
  const body = await res.json();

  assert.strictEqual(res.status, 409);
  assert.strictEqual(body.message, "Your vote has already been recorded");
  assert.strictEqual(body.receipt, undefined);

  const { writes, commits } = ctx.db.state;
  assert.strictEqual(writes.filter((w) => /INSERT INTO votes_meta/.test(w.sql)).length, 0);
  assert.strictEqual(writes.filter((w) => /UPDATE voter_registrations SET status = 'voted'/.test(w.sql)).length, 1);
  assert.strictEqual(commits, 1);
  await until(() => ctx.db.state.released === ctx.db.state.opened, "all connections released");
});
