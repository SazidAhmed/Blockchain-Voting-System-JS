// Loads the real election route files with a stubbed pool: /my-votes must not
// be read as an election ID, and /admin/all must keep its columns.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const backend = path.resolve(__dirname, "../../services/backend");
process.env.JWT_SECRET = "j".repeat(40);
process.env.NULLIFIER_SECRET = "n".repeat(40);
const realSetInterval = global.setInterval;
global.setInterval = (...args) => realSetInterval(...args).unref();

const queries = [];
const pool = {
  async query(sql, params) {
    queries.push({ sql, params });
    if (/token_blacklist/.test(sql)) return [[]];
    if (/FROM users WHERE id/.test(sql)) {
      return [[{ registration_status: "active", password_changed_at: null }]];
    }
    if (/FROM voter_registrations WHERE user_id = \? AND status = 'voted'/.test(sql)) {
      return [[{ election_id: 3 }, { election_id: 8 }]];
    }
    if (/FROM elections e/.test(sql)) {
      return [[{ id: 3, title: "T", results_released: 0, tally_key: "secret", candidates_count: 2, registrations_count: 5, votes_count: 4 }]];
    }
    if (/FROM candidates/.test(sql)) return [[{ id: 1, name: "A", description: null, election_id: 3, is_locked: 0 }]];
    if (/FROM elections WHERE id/.test(sql)) return [[]];
    return [[]];
  },
  getConnection() {
    throw new Error("not used");
  },
};
require.cache[path.join(backend, "config/db.js")] = { id: "db", filename: "db", loaded: true, exports: { pool } };

const express = require(path.join(backend, "node_modules/express"));
const jwt = require(path.join(backend, "node_modules/jsonwebtoken"));
const token = (role) => jwt.sign({ id: 7, role }, process.env.JWT_SECRET);

test("my-votes and admin/all are served by their own routes", async (t) => {
  const log = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = log;
  });
  const app = express();
  app.use(express.json());
  app.use("/api/elections", require(path.join(backend, "routes/elections")));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const url = (p) => `http://127.0.0.1:${server.address().port}/api/elections${p}`;
  const get = (p, role) => fetch(url(p), { headers: { "x-auth-token": token(role) } });

  const mine = await get("/my-votes", "student");
  assert.strictEqual(mine.status, 200);
  assert.deepStrictEqual(await mine.json(), { electionIds: [3, 8] });
  assert.strictEqual((await fetch(url("/my-votes"))).status, 401);

  const all = await get("/admin/all", "admin");
  assert.strictEqual(all.status, 200);
  const [election] = await all.json();
  assert.strictEqual(election.candidates_count, 2);
  assert.strictEqual(election.registrations_count, 5);
  assert.strictEqual(election.votes_count, 4);
  assert.strictEqual(election.tally_key, undefined);
  const adminSql = queries.find((q) => /FROM elections e/.test(q.sql)).sql;
  assert.ok(!/JOIN/.test(adminSql), "no join multiplies the counts");
});
