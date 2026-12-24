// Election rules of the admin routes against a stub database: status changes,
// release, candidate changes, audit log filters, the list without a tally and
// the tally's integrity flag. Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const crypto = require("node:crypto");

const backend = path.resolve(__dirname, "../../services/backend");
process.env.JWT_SECRET = "j".repeat(40);
process.env.NULLIFIER_SECRET = "n".repeat(40);
process.env.TALLY_KEY_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
const realSetInterval = global.setInterval;
global.setInterval = (...args) => realSetInterval(...args).unref();

// The blockchain node: an empty ledger, with every call recorded
const nodeCalls = [];
const fakeAxios = {
  create: () => ({
    // Used when a local .env sets BLOCKCHAIN_API_KEY
    defaults: { headers: { common: {} } },
    post: async (url) => (nodeCalls.push(url), {}),
    get: async (url) => (nodeCalls.push(url), { data: { voteCount: 0, votes: [] } }),
  }),
};
const axiosFile = require.resolve(path.join(backend, "node_modules/axios"));
require.cache[axiosFile] = { id: axiosFile, filename: axiosFile, loaded: true, exports: fakeAxios };

const db = {};
const reset = (extra = {}) => {
  Object.assign(db, {
    election: {
      id: 9,
      status: "pending",
      is_locked: 0,
      start_date: new Date(Date.now() + 1e7),
      end_date: new Date(Date.now() + 2e7),
      results_released: 0,
    },
    // What a read holding the row sees when it differs from a plain read,
    // as after an activation by another request
    lockedRead: null,
    candidateCount: 2,
    ownCandidates: [1, 2],
    recordedVotes: 0,
    writes: [],
    logQueries: [],
    open: 0,
  });
  Object.assign(db, extra);
  nodeCalls.length = 0;
};

const answer = (sql, params, conn) => {
  if (/token_blacklist/.test(sql)) return [];
  if (/FROM users WHERE id/.test(sql)) return [{ registration_status: "active", password_changed_at: null }];
  if (/FROM elections e/.test(sql)) return [{ id: 3, results_released: 1, tally_key: "k", votes_count: 4 }];
  if (/FROM elections WHERE id = \? FOR UPDATE/.test(sql)) {
    conn.locked = true;
    const row = db.lockedRead || db.election;
    return row ? [{ ...row }] : [];
  }
  if (/FROM elections WHERE id/.test(sql)) return db.election ? [{ ...db.election }] : [];
  if (/COUNT\(\*\) AS total FROM candidates/.test(sql)) return [{ total: db.candidateCount }];
  if (/COUNT\(\*\) AS recorded/.test(sql)) return [{ recorded: db.recordedVotes }];
  if (/FROM admin_audit_logs l/.test(sql)) {
    db.logQueries.push({ sql, params });
    return /COUNT/.test(sql) ? [{ total: 0 }] : [];
  }
  if (/FROM candidates WHERE election_id = \? FOR UPDATE/.test(sql)) return db.ownCandidates.map((id) => ({ id }));
  if (/^SELECT id, name FROM candidates WHERE id = \?/.test(sql)) return [{ id: 1, name: "Alice" }];
  if (/^\s*(INSERT INTO|UPDATE|DELETE FROM) (elections|candidates)/.test(sql)) {
    // inTransaction: written by the connection that holds the election row
    db.writes.push({ sql, params, inTransaction: !!conn.locked });
    return { insertId: 5, affectedRows: 1 };
  }
  return [];
};

const pool = {
  async getConnection() {
    db.open++;
    const conn = {
      locked: false,
      async beginTransaction() {},
      async commit() {
        conn.locked = false;
      },
      async rollback() {
        conn.locked = false;
      },
      release() {
        db.open--;
      },
      async query(sql, params) {
        return [answer(sql, params, conn)];
      },
    };
    return conn;
  },
  async query(sql, params) {
    return [answer(sql, params, {})];
  },
};
require.cache[path.join(backend, "config/db.js")] = { id: "db", filename: "db", loaded: true, exports: { pool } };

const express = require(path.join(backend, "node_modules/express"));
const jwt = require(path.join(backend, "node_modules/jsonwebtoken"));
const token = jwt.sign({ id: 7, role: "admin" }, process.env.JWT_SECRET);
const settle = () => new Promise((r) => setTimeout(r, 30));

async function serve(t) {
  const log = [console.error, console.log, console.warn];
  console.error = console.log = console.warn = () => {};
  const app = express();
  app.use(express.json());
  app.use("/e", require(path.join(backend, "routes/elections")));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    [console.error, console.log, console.warn] = log;
    server.close();
    server.closeAllConnections();
  });
  return async (method, p, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/e${p}`, {
      method,
      headers: { "x-auth-token": token, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const json = await res.json();
    await settle();
    return { status: res.status, body: json };
  };
}

const election = (extra) => {
  reset();
  Object.assign(db.election, extra);
};
const activated = () => ({ ...db.election, status: "active" });
const activate = (call) => call("PATCH", "/9/status", { status: "active" });
const nothingWritten = () => {
  assert.deepStrictEqual(db.writes, []);
  assert.strictEqual(db.open, 0);
};
const writtenUnderLock = () => {
  assert.ok(db.writes.length > 0);
  assert.ok(db.writes.every((w) => w.inTransaction), "written with the election row held");
  assert.strictEqual(db.open, 0);
};

test("status: a ready pending election is activated with the row held", async (t) => {
  election();
  const call = await serve(t);
  assert.strictEqual((await activate(call)).status, 200);
  writtenUnderLock();
});

test("status: activation needs 2 candidates", async (t) => {
  election();
  db.candidateCount = 1;
  const call = await serve(t);
  const res = await activate(call);
  assert.strictEqual(res.status, 400);
  assert.match(res.body.message, /2 candidates/);
  nothingWritten();
});

test("status: an ended election is not activated", async (t) => {
  election({ end_date: new Date(Date.now() - 1000) });
  const call = await serve(t);
  const res = await activate(call);
  assert.strictEqual(res.status, 400);
  assert.match(res.body.message, /end date/);
  nothingWritten();
});

test("status: a completed election cannot go back to active", async (t) => {
  election({ status: "completed" });
  const call = await serve(t);
  assert.strictEqual((await activate(call)).status, 403);
  nothingWritten();
});

test("release: refused while voting is open, allowed once it ended", async (t) => {
  election({ status: "active" });
  const call = await serve(t);
  assert.strictEqual((await call("POST", "/9/release")).status, 403);
  nothingWritten();

  db.election.end_date = new Date(Date.now() - 1000);
  assert.strictEqual((await call("POST", "/9/release")).status, 200);
  assert.match(db.writes[0].sql, /results_released = TRUE/);
});

const update = {
  title: "Student council",
  description: "Yearly student council vote",
  startDate: new Date(Date.now() + 1e7).toISOString(),
  endDate: new Date(Date.now() + 2e7).toISOString(),
  candidates: [{ id: 1, name: "Alice" }, { name: "Bob" }],
};

test("update: a pending election is saved with the row held", async (t) => {
  election();
  const call = await serve(t);
  assert.strictEqual((await call("PUT", "/9", update)).status, 200);
  writtenUnderLock();
});

test("update: another election's candidate is refused", async (t) => {
  election();
  const call = await serve(t);
  const res = await call("PUT", "/9", { ...update, candidates: [{ id: 1, name: "Alice" }, { id: 44, name: "Eve" }] });
  assert.strictEqual(res.status, 400);
  assert.match(res.body.message, /does not belong/);
  assert.strictEqual(db.writes.filter((w) => /candidates/.test(w.sql)).length, 0);
  assert.strictEqual(db.open, 0);
});

test("update: an election activated meanwhile is refused", async (t) => {
  election();
  db.lockedRead = activated();
  const call = await serve(t);
  assert.strictEqual((await call("PUT", "/9", update)).status, 403);
  nothingWritten();
});

test("candidates: added and deleted with the row held", async (t) => {
  election();
  const call = await serve(t);
  assert.strictEqual((await call("POST", "/9/candidates", { name: "  Carol " })).status, 201);
  assert.deepStrictEqual(db.writes[0].params, ["9", "Carol", null, false]);
  assert.strictEqual((await call("DELETE", "/9/candidates/1")).status, 200);
  assert.strictEqual(db.writes.length, 2);
  writtenUnderLock();
});

test("candidates: neither added nor deleted once the election is active", async (t) => {
  election();
  db.lockedRead = activated();
  const call = await serve(t);
  assert.strictEqual((await call("POST", "/9/candidates", { name: "Carol" })).status, 403);
  assert.strictEqual((await call("DELETE", "/9/candidates/1")).status, 403);
  nothingWritten();
});

test("candidates: a bad name or description and a 51st candidate are refused", async (t) => {
  election();
  const call = await serve(t);
  for (const body of [
    {},
    { name: "   " },
    { name: "A" },
    { name: 42 },
    { name: "x".repeat(256) },
    { name: "Carol", description: "x".repeat(1001) },
    { name: "Carol", description: { a: 1 } },
  ]) {
    const res = await call("POST", "/9/candidates", body);
    assert.strictEqual(res.status, 400, JSON.stringify(body).slice(0, 60));
    assert.match(res.body.message, /Candidate/);
  }
  db.candidateCount = 50;
  const res = await call("POST", "/9/candidates", { name: "Carol" });
  assert.strictEqual(res.status, 400);
  assert.match(res.body.message, /Maximum 50/);
  nothingWritten();
});

test("audit logs: all admins by default, filters reach SQL as parameters", async (t) => {
  reset();
  const call = await serve(t);
  assert.strictEqual((await call("GET", "/admin/audit-logs")).status, 200);
  const [rows, total] = db.logQueries;
  assert.ok(!/WHERE/.test(rows.sql + total.sql), "no admin filter");
  assert.match(rows.sql, /LEFT JOIN users/);
  assert.deepStrictEqual(rows.params, [100, 0]);

  db.logQueries = [];
  await call("GET", "/admin/audit-logs?adminId=4&action=ADD_CANDIDATE'&status=failed&limit=9999&offset=abc");
  const values = [4, "ADD_CANDIDATE'", "failed"];
  assert.deepStrictEqual(db.logQueries[0].params, [...values, 200, 0]);
  assert.deepStrictEqual(db.logQueries[1].params, values);
  for (const { sql } of db.logQueries) {
    assert.match(sql, /l\.admin_id = \? AND l\.action_type = \? AND l\.status = \?/);
    assert.ok(!sql.includes("ADD_CANDIDATE"));
  }

  assert.strictEqual((await call("GET", "/admin/audit-logs?status=other")).status, 400);
});

test("admin/all does not tally released elections", async (t) => {
  reset();
  const call = await serve(t);
  const res = await call("GET", "/admin/all");
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body[0].votes_count, 4);
  assert.deepStrictEqual(nodeCalls, []);
});

test("tally: consistent is false when the ledger and votes_meta counts differ", async () => {
  const { computeElectionTally } = require(path.join(backend, "services/tally"));
  const { wrapElectionKey } = require(path.join(backend, "utils/electionKeys"));
  const { privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const tally_key = wrapElectionKey(privateKey);
  const log = console.error;
  console.error = () => {};
  try {
    reset();
    const same = await computeElectionTally({ id: 101, tally_key }, []);
    assert.strictEqual(same.integrity.consistent, true);
    db.recordedVotes = 3;
    const short = await computeElectionTally({ id: 102, tally_key }, []);
    assert.strictEqual(short.integrity.consistent, false);
    assert.strictEqual(short.integrity.recordedVotes, 3);
  } finally {
    console.error = log;
  }
});

test("voter app: the integrity warning shows only for an inconsistent tally", async () => {
  const { integrityWarning } = await import(
    path.resolve(__dirname, "../../services/frontend/src/utils/electionFormat.js")
  );
  assert.match(integrityWarning({ integrity: { consistent: false } }), /integrity check/);
  assert.strictEqual(integrityWarning({ integrity: { consistent: true } }), null);
  assert.strictEqual(integrityWarning({}), null);
});
