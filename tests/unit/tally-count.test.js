// The tally asks the node for the vote count first and downloads the votes
// only when the count is new or changed. Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const backend = path.resolve(__dirname, "../../services/backend");
const stub = (rel, exports) => {
  const file = require.resolve(path.join(backend, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

const calls = [];
let ledger = [];
let countEndpoint = true;
const fakeAxios = {
  create: () => ({
    post: async (url) => (calls.push(`POST ${url}`), {}),
    get: async (url) => {
      calls.push(`GET ${url}`);
      if (url.endsWith("/vote-count")) {
        if (!countEndpoint) throw new Error("404");
        return { data: { voteCount: ledger.length } };
      }
      return { data: { voteCount: ledger.length, votes: ledger } };
    },
  }),
};
const axiosFile = require.resolve(path.join(backend, "node_modules/axios"));
require.cache[axiosFile] = { id: axiosFile, filename: axiosFile, loaded: true, exports: fakeAxios };
stub("config/db.js", { pool: { query: async () => [[{ recorded: 0 }]] } });
stub("utils/electionKeys.js", { unwrapElectionKey: () => "key" });
let counted = 0;
stub("services/ballotCount.js", {
  countBallots: async (votes) => ({
    tally: {}, counted: ++counted, invalid: 0, rejectedSignatures: 0, duplicates: 0, uniqueNullifiers: votes.length,
  }),
});

const { computeElectionTally } = require(path.join(backend, "services/tally"));
const downloads = () => calls.filter((c) => c.endsWith("/results")).length;

test("tally: an unchanged vote count is answered from the cache without downloading votes", async () => {
  const log = console.error;
  console.error = () => {};
  const election = { id: 1, tally_key: "x" };
  ledger = [{ n: 1 }, { n: 2 }];
  const realNow = Date.now;
  try {
    const first = await computeElectionTally(election, []);
    assert.strictEqual(downloads(), 1);

    Date.now = () => realNow() + 60_000; // past the 30 s freshness window
    const second = await computeElectionTally(election, []);
    assert.strictEqual(second, first);
    assert.strictEqual(downloads(), 1, "no second download");
    assert.ok(calls.some((c) => c.endsWith("/vote-count")));

    ledger = [{ n: 1 }, { n: 2 }, { n: 3 }];
    Date.now = () => realNow() + 120_000;
    const third = await computeElectionTally(election, []);
    assert.notStrictEqual(third, first);
    assert.strictEqual(downloads(), 2, "a changed count downloads again");
    assert.strictEqual(third.integrity.ledgerVotes, 3);

    // an older node without the endpoint still works, by downloading
    countEndpoint = false;
    Date.now = () => realNow() + 180_000;
    await computeElectionTally(election, []);
    assert.strictEqual(downloads(), 3);
  } finally {
    Date.now = realNow;
    console.error = log;
  }
});
