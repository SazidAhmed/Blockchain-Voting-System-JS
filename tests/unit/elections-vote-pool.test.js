// A vote request must give its pooled connection back before it writes audit
// logs, because the audit logger needs a connection of its own. With the
// connection held, enough repeat votes used every pooled connection while all
// of them waited for one more, and the backend froze for good.
// The pool below follows mysql2: 25 connections, a FIFO queue of 1000, no
// acquire timeout, and row locks held until commit or rollback.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const path = require("node:path");

const backend = path.resolve(__dirname, "../../services/backend");
process.env.JWT_SECRET = "j".repeat(40);
process.env.NULLIFIER_SECRET = "n".repeat(40);
process.env.BLOCKCHAIN_NODE_URL = "http://127.0.0.1:9";

// The rate limiter stores start intervals that would keep the test process alive
const realSetInterval = global.setInterval;
global.setInterval = (...args) => realSetInterval(...args).unref();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const PUB = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");

const locks = new Map();
let waiters = [];
async function lock(conn, key) {
  for (;;) {
    const owner = locks.get(key);
    if (!owner) {
      locks.set(key, conn);
      conn.held.add(key);
      return;
    }
    if (owner === conn) return;
    await new Promise((r) => waiters.push(r));
  }
}
function unlock(conn) {
  for (const k of conn.held) locks.delete(k);
  conn.held.clear();
  const w = waiters;
  waiters = [];
  w.forEach((r) => r());
}

const LIMIT = 25;
let used = 0;
const queue = [];
class Conn {
  held = new Set();
  async beginTransaction() {
    await sleep(1);
  }
  async commit() {
    await sleep(3);
    unlock(this);
  }
  async rollback() {
    await sleep(1);
    unlock(this);
  }
  release() {
    unlock(this);
    const next = queue.shift();
    if (next) next(new Conn());
    else used--;
  }
  async query(sql, params) {
    await sleep(1);
    if (/token_blacklist/.test(sql)) return [[]];
    if (/FROM elections/.test(sql)) {
      return [[{ id: 1, status: "active", start_date: new Date(Date.now() - 1e6), end_date: new Date(Date.now() + 1e7) }]];
    }
    if (/FROM users/.test(sql)) return [[{ public_key: PUB }]];
    if (/audit_logs ORDER BY/.test(sql)) {
      await lock(this, "audit");
      return [[{ log_hash: "x" }]];
    }
    if (/voter_registrations WHERE .*FOR UPDATE/.test(sql)) {
      await lock(this, `reg${params[0]}`);
      return [[{ id: 1, status: "voted" }]];
    }
    return [{ affectedRows: 1, insertId: 1 }];
  }
}
const pool = {
  getConnection() {
    if (used < LIMIT) {
      used++;
      return Promise.resolve(new Conn());
    }
    if (queue.length >= 1000) return Promise.reject(new Error("Queue limit reached."));
    return new Promise((resolve) => queue.push(resolve));
  },
  async query(sql, params) {
    const conn = await this.getConnection();
    try {
      return await conn.query(sql, params);
    } finally {
      conn.release();
    }
  },
};
require.cache[path.join(backend, "config/db.js")] = {
  id: "db",
  filename: "db",
  loaded: true,
  exports: { pool },
};

const express = require(path.join(backend, "node_modules/express"));
const jwt = require(path.join(backend, "node_modules/jsonwebtoken"));
const { deriveNullifier } = require(path.join(backend, "utils/nullifier"));

test("repeat votes from several accounts do not exhaust the connection pool", async (t) => {
  const log = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = log;
  });

  const app = express();
  app.use(express.json());
  app.use("/e", require(path.join(backend, "routes/elections/voting")));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const { port } = server.address();

  const users = 5;
  const perUser = 10;
  const body = (u) => {
    const d = {
      encryptedBallot: crypto.randomBytes(256).toString("base64"),
      nullifier: deriveNullifier(u, "1"),
      electionId: "1",
      timestamp: Date.now(),
    };
    const signature = crypto
      .sign("sha256", Buffer.from(JSON.stringify(d, Object.keys(d).sort())), {
        key: keys.privateKey,
        dsaEncoding: "ieee-p1363",
      })
      .toString("base64");
    return { ...d, signature, publicKey: PUB };
  };

  let answered = 0;
  const statuses = {};
  for (let u = 1; u <= users; u++) {
    for (let i = 0; i < perUser; i++) {
      fetch(`http://127.0.0.1:${port}/e/1/vote`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-auth-token": jwt.sign({ id: u, role: "student" }, process.env.JWT_SECRET),
        },
        body: JSON.stringify(body(u)),
      })
        .then((r) => {
          statuses[r.status] = (statuses[r.status] || 0) + 1;
          answered++;
        })
        .catch(() => {});
    }
  }

  const deadline = Date.now() + 5000;
  while (answered < users * perUser && Date.now() < deadline) await sleep(20);

  assert.strictEqual(answered, users * perUser, `answered ${answered}, in use ${used}/${LIMIT}`);
  assert.strictEqual(statuses[400], users * perUser);
  assert.strictEqual(used, 0, "every connection is back in the pool");
});
