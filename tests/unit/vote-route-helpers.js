// Shared setup for tests of POST /elections/:id/vote: a fake blockchain node
// (a real HTTP server, so the route's axios client talks to it), a fake
// database pool, and the route mounted on an express app.
const http = require("node:http");
const crypto = require("node:crypto");
const path = require("node:path");

const backend = path.resolve(__dirname, "../../services/backend");
const keys = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const PUB = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function until(check, what, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}

// The node answers with whatever the test sets in `node.handlers`
async function startFakeNode() {
  const node = {
    calls: [],
    handlers: {},
    server: null,
    url: null,
  };
  node.server = http.createServer((req, res) => {
    const key = `${req.method} ${req.url.split("?")[0].replace(/\/elections\/[^/]+\//, "/elections/:id/")}`;
    node.calls.push(key);
    req.resume();
    req.on("end", () => {
      const handler = node.handlers[key];
      const reply = (status, body) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (handler) handler(reply);
      else reply(404, { message: "not found" });
    });
  });
  await new Promise((r) => node.server.listen(0, "127.0.0.1", r));
  node.url = `http://127.0.0.1:${node.server.address().port}`;
  node.count = (key) => node.calls.filter((c) => c === key).length;
  node.close = () => {
    node.server.close();
    node.server.closeAllConnections();
  };
  return node;
}

// Records every write so a test can look at what the route stored
function makePool() {
  const state = { writes: [], opened: 0, released: 0, commits: 0, rollbacks: 0, userPublicKey: PUB };
  class Conn {
    // Audit logging has its own connection and transaction; only count the vote's
    voteWrites = false;
    async beginTransaction() {}
    async commit() {
      if (this.voteWrites) state.commits++;
    }
    async rollback() {
      if (this.voteWrites) state.rollbacks++;
    }
    release() {
      state.released++;
    }
    async query(sql, params) {
      if (/token_blacklist/.test(sql)) return [[]];
      if (/FROM elections/.test(sql)) {
        return [[{ id: 1, status: "active", start_date: new Date(Date.now() - 1e6), end_date: new Date(Date.now() + 1e7) }]];
      }
      // Any users query gets one row (the auth middleware may read the account)
      if (/FROM users/.test(sql)) {
        return [[{ id: 1, public_key: state.userPublicKey, role: "student", registration_status: "verified", password_changed_at: null }]];
      }
      if (/audit_logs ORDER BY/.test(sql)) return [[{ log_hash: "x" }]];
      if (/FROM voter_registrations/.test(sql)) return [[]];
      if (!/audit_logs/.test(sql)) this.voteWrites = true;
      state.writes.push({ sql, params });
      return [{ affectedRows: 1, insertId: 7 }];
    }
  }
  return {
    state,
    reset() {
      Object.assign(state, { writes: [], opened: 0, released: 0, commits: 0, rollbacks: 0, userPublicKey: PUB });
    },
    pool: {
      async getConnection() {
        state.opened++;
        return new Conn();
      },
      async query(sql, params) {
        const conn = await this.getConnection();
        try {
          return await conn.query(sql, params);
        } finally {
          conn.release();
        }
      },
    },
  };
}

// Call before requiring the route. Returns what a test needs to drive it.
async function setupVoteRoute() {
  process.env.JWT_SECRET = "j".repeat(40);
  process.env.NULLIFIER_SECRET = "n".repeat(40);
  process.env.VOTE_AUTHORITY_PRIVATE_KEY = crypto
    .generateKeyPairSync("ec", { namedCurve: "P-256" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64");
  const node = await startFakeNode();
  process.env.BLOCKCHAIN_NODE_URL = node.url;

  // The rate limiter starts intervals that would keep the test process alive
  const realSetInterval = global.setInterval;
  global.setInterval = (...args) => realSetInterval(...args).unref();

  const db = makePool();
  require.cache[path.join(backend, "config/db.js")] = {
    id: "db",
    filename: "db",
    loaded: true,
    exports: { pool: db.pool },
  };

  const express = require(path.join(backend, "node_modules/express"));
  const jwt = require(path.join(backend, "node_modules/jsonwebtoken"));
  const { deriveNullifier } = require(path.join(backend, "utils/nullifier"));
  const app = express();
  app.use(express.json());
  app.use("/e", require(path.join(backend, "routes/elections/voting")));
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/e/1`;
  const token = (id) => jwt.sign({ id, role: "student" }, process.env.JWT_SECRET);

  // A correctly signed vote package for this account
  const votePackage = (userId, encryptedBallot = crypto.randomBytes(256).toString("base64")) => {
    const d = {
      encryptedBallot,
      nullifier: deriveNullifier(userId, "1"),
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
  const castVote = (userId, pkg) =>
    fetch(`${base}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-auth-token": token(userId) },
      body: JSON.stringify(pkg),
    });

  return {
    node,
    db,
    base,
    token,
    votePackage,
    castVote,
    expectedNullifier: (userId) => deriveNullifier(userId, "1"),
    close() {
      server.close();
      server.closeAllConnections();
      node.close();
    },
  };
}

module.exports = { setupVoteRoute, until, sleep };
