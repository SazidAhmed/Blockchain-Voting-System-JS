// Mining after a vote: the voter gets the answer once the vote is committed,
// without waiting for /mine, and a burst of votes shares one mining loop that
// runs one more round for the votes that arrived during a round.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const { setupVoteRoute, until, sleep } = require("./vote-route-helpers");

test("the reply does not wait for /mine; votes during a round cause exactly one more round", async (t) => {
  const log = console.error;
  console.error = () => {};
  const ctx = await setupVoteRoute();
  t.after(() => {
    console.error = log;
    ctx.close();
  });

  // /mine hangs until the test lets it answer
  const held = [];
  ctx.node.handlers["POST /mine"] = (reply) => held.push(() => reply(200, { message: "New block forged" }));
  let n = 0;
  ctx.node.handlers["POST /vote"] = (reply) =>
    reply(200, { receipt: { transactionHash: String(++n).padStart(64, "0"), blockIndex: n, timestamp: 1 } });

  // The first reply arrives while its /mine call is still hanging
  const first = await ctx.castVote(1, ctx.votePackage(1));
  assert.strictEqual(first.status, 200);
  assert.strictEqual((await first.json()).message, "Vote cast successfully");
  await until(() => ctx.node.count("POST /mine") === 1, "first mining round");
  assert.strictEqual(held.length, 1);

  // Two more votes during the round: both answered, no second loop started
  for (const user of [2, 3]) {
    const res = await ctx.castVote(user, ctx.votePackage(user));
    assert.strictEqual(res.status, 200);
  }
  await sleep(50);
  assert.strictEqual(ctx.node.count("POST /mine"), 1);

  // The round ends: exactly one more round covers both late votes
  held.shift()();
  await until(() => ctx.node.count("POST /mine") === 2, "one more round");
  held.shift()();
  await sleep(150);
  assert.strictEqual(ctx.node.count("POST /mine"), 2);

  // Idle again: the next vote starts a fresh loop
  const last = await ctx.castVote(4, ctx.votePackage(4));
  assert.strictEqual(last.status, 200);
  await until(() => ctx.node.count("POST /mine") === 3, "new loop after idle");
  held.shift()();
  await sleep(100);
  assert.strictEqual(ctx.node.count("POST /mine"), 3);
});
