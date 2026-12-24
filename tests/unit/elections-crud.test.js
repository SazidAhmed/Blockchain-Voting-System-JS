// Election create and delete against a stub database that keeps transactions
// apart: nothing is saved until commit, and every connection taken must be
// given back. Run with: node --test "tests/unit/*.test.js"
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

const db = {
  elections: [],
  candidates: [],
  deletes: [],
  open: 0,
  failCandidates: false,
  lockedAfterCheck: false,
  nextId: 1,
  row: null,
};

class Conn {
  pending = { elections: [], candidates: [] };
  released = false;
  async beginTransaction() {}
  async commit() {
    db.elections.push(...this.pending.elections);
    db.candidates.push(...this.pending.candidates);
  }
  async rollback() {
    this.pending = { elections: [], candidates: [] };
  }
  release() {
    if (!this.released) db.open--;
    this.released = true;
  }
  async query(sql, params) {
    if (/token_blacklist/.test(sql)) return [[]];
    if (/INSERT INTO elections/.test(sql)) {
      const id = db.nextId++;
      this.pending.elections.push({ id, title: params[0] });
      return [{ insertId: id }];
    }
    if (/INSERT INTO candidates/.test(sql)) {
      if (db.failCandidates) throw new Error("candidates insert failed");
      this.pending.candidates.push(...params[0]);
      return [{ affectedRows: params[0].length }];
    }
    // the auth middleware may read the user row: any FROM users answers one row
    if (/^\s*DELETE/.test(sql)) {
      db.deletes.push(sql);
      return [{ affectedRows: 1 }];
    }
    if (/FROM users/.test(sql)) return [[{ id: 7 }]];
    if (/FROM admin_audit_logs/.test(sql) || /FROM audit_logs/.test(sql)) return [[]];
    if (/FROM elections WHERE id = \? FOR UPDATE/.test(sql)) {
      if (db.lockedAfterCheck) db.row.is_locked = 1;
      return [[db.row ? { is_locked: db.row.is_locked } : undefined].filter(Boolean)];
    }
    if (/FROM elections WHERE id/.test(sql)) return [db.row ? [{ ...db.row }] : []];
    if (/COUNT\(\*\) AS votes/.test(sql)) return [[{ votes: 0 }]];
    return [{ affectedRows: 1, insertId: 1 }];
  }
}
const pool = {
  async getConnection() {
    db.open++;
    return new Conn();
  },
  async query(sql, params) {
    const conn = await this.getConnection();
    try {
      const result = await conn.query(sql, params);
      await conn.commit(); // a statement outside a transaction saves at once
      return result;
    } finally {
      conn.release();
    }
  },
};
require.cache[path.join(backend, "config/db.js")] = { id: "db", filename: "db", loaded: true, exports: { pool } };

const express = require(path.join(backend, "node_modules/express"));
const jwt = require(path.join(backend, "node_modules/jsonwebtoken"));
const token = jwt.sign({ id: 7, role: "admin" }, process.env.JWT_SECRET);

async function serve(t) {
  const log = [console.error, console.log, console.warn];
  console.error = console.log = console.warn = () => {};
  const app = express();
  app.use(express.json());
  app.use("/e", require(path.join(backend, "routes/elections/crud")));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    [console.error, console.log, console.warn] = log;
    server.close();
    server.closeAllConnections();
  });
  const call = (method, p, body) =>
    fetch(`http://127.0.0.1:${server.address().port}/e${p}`, {
      method,
      headers: { "x-auth-token": token, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
  return call;
}

const reset = (row) => {
  Object.assign(db, { elections: [], candidates: [], deletes: [], open: 0, failCandidates: false, lockedAfterCheck: false, row });
};
const newElection = {
  title: "Student council",
  description: "Yearly student council vote",
  startDate: new Date(Date.now() + 1e7).toISOString(),
  endDate: new Date(Date.now() + 2e7).toISOString(),
  candidates: [{ name: "Alice" }, { name: "Bob" }],
};
const settle = () => new Promise((r) => setTimeout(r, 30));

test("create: election and candidates are saved together", async (t) => {
  reset(null);
  const call = await serve(t);
  const res = await call("POST", "/", newElection);
  assert.strictEqual(res.status, 201);
  await settle();
  assert.strictEqual(db.elections.length, 1);
  assert.strictEqual(db.candidates.length, 2);
  assert.strictEqual(db.open, 0);
});

test("create: a failing candidate insert leaves no election and frees the connection", async (t) => {
  reset(null);
  db.failCandidates = true;
  const call = await serve(t);
  const res = await call("POST", "/", newElection);
  assert.strictEqual(res.status, 500);
  await settle();
  assert.strictEqual(db.elections.length, 0);
  assert.strictEqual(db.open, 0);
});

const pending = (extra) => ({ id: 9, title: "T", status: "pending", start_date: new Date(Date.now() + 1e7), is_locked: 0, ...extra });

test("delete: a locked election is refused and nothing is deleted", async (t) => {
  reset(pending({ is_locked: 1 }));
  const call = await serve(t);
  const res = await call("DELETE", "/9");
  assert.strictEqual(res.status, 403);
  assert.match((await res.json()).reason, /immutable/);
  await settle();
  assert.deepStrictEqual(db.deletes, []);
  assert.strictEqual(db.open, 0);
});

test("delete: a lock set after the first check is caught inside the transaction", async (t) => {
  reset(pending());
  db.lockedAfterCheck = true;
  const call = await serve(t);
  const res = await call("DELETE", "/9");
  assert.strictEqual(res.status, 403);
  await settle();
  assert.deepStrictEqual(db.deletes, []);
  assert.strictEqual(db.open, 0);
});

test("delete: an unlocked pending election is deleted", async (t) => {
  reset(pending());
  const call = await serve(t);
  const res = await call("DELETE", "/9");
  assert.strictEqual(res.status, 200);
  await settle();
  assert.strictEqual(db.deletes.length, 3);
  assert.strictEqual(db.open, 0);
});
