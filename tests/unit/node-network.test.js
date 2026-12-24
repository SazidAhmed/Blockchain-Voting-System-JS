// Two real blockchain-node processes talking over Socket.IO.
// Run with: node --test "tests/unit/*.test.js"   (needs `npm ci` in services/blockchain-node and services/backend)
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
});
process.env.VOTE_AUTHORITY_PRIVATE_KEY = privateKey
  .export({ format: "der", type: "pkcs8" })
  .toString("base64");
const AUTHORITY_PUBLIC = publicKey
  .export({ format: "der", type: "spki" })
  .toString("base64");

const root = path.resolve(__dirname, "../..");
const nodeDir = path.join(root, "services/blockchain-node");
const { signVoteTransaction } = require(
  path.join(root, "services/backend/utils/voteAuthority"),
);

const API_KEY = "unit-test-api-key-0123456789";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "voting-nodes-"));
const children = new Set();
test.after(() => {
  for (const c of children) c.kill("SIGKILL");
  fs.rmSync(tmp, { recursive: true, force: true });
});

let counter = 0;
function vote(ballotSize = 200) {
  const n = ++counter;
  const v = {
    electionId: "1",
    encryptedBallot: crypto.randomBytes(ballotSize).toString("base64"),
    nullifier: crypto.createHash("sha256").update(`n-${n}-${Math.random()}`).digest("hex"),
    timestamp: Date.now(),
  };
  return { ...v, authoritySignature: signVoteTransaction(v) };
}

// A port is picked now and used later, so it must lie below the range the
// system hands out by itself, or another process can take it in between
async function freePort() {
  const port = crypto.randomInt(10000, 30000);
  const free = await new Promise((resolve) => {
    const s = net.createServer();
    s.once("error", () => resolve(false));
    s.listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
  });
  return free ? port : freePort();
}

// A node process; `dir` keeps its LevelDB between restarts
function startNode({ dir, id, port, peers = "", env = {} }) {
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  const child = spawn(process.execPath, [path.join(nodeDir, "index.js")], {
    cwd: dir,
    env: {
      ...process.env,
      NODE_ID: id,
      PORT: String(port),
      PEERS: peers,
      BLOCKCHAIN_API_KEY: API_KEY,
      VOTE_AUTHORITY_PUBLIC_KEY: AUTHORITY_PUBLIC,
      NODE_ENV: "production",
      NODE_VOTE_RATE_LIMIT: "1000000",
      ...env,
    },
  });
  const node = { child, port, dir, log: "" };
  child.stdout.on("data", (d) => (node.log += d));
  child.stderr.on("data", (d) => (node.log += d));
  children.add(child);
  return node;
}

async function stopNode(node) {
  if (node.child.exitCode !== null) return;
  const exited = new Promise((r) => node.child.once("exit", r));
  node.child.kill("SIGKILL");
  await exited;
  children.delete(node.child);
}

async function api(node, method, url, body) {
  const res = await fetch(`http://127.0.0.1:${node.port}${url}`, {
    method,
    headers: { "x-api-key": API_KEY, "content-type": "application/json" },
    body: body && JSON.stringify(body),
  });
  return res.json();
}

async function until(what, fn, node, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (last) return last;
    } catch {
      /* node not up yet */
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.fail(`timed out waiting for ${what}\n${node ? node.log.slice(-1500) : ""}`);
}

const ready = (node) => until("node to start", () => api(node, "GET", "/health"), node);
const length = async (node) => (await api(node, "GET", "/chain?last=1")).length;
const tipHash = async (node) => (await api(node, "GET", "/chain?last=1")).chain[0].hash;
const connected = (node) =>
  until("peer link", async () => (await api(node, "GET", "/peers")).totalPeers > 0, node);
async function sameChain(a, b, what) {
  await until(
    what,
    async () => {
      const [la, lb] = [await length(a), await length(b)];
      return la === lb && (await tipHash(a)) === (await tipHash(b));
    },
    a,
  );
}

async function pair(name, aEnv) {
  const [pa, pb] = [await freePort(), await freePort()];
  const dirs = { a: path.join(tmp, `${name}-a`), b: path.join(tmp, `${name}-b`) };
  const peersA = `http://127.0.0.1:${pb}`;
  const peersB = `http://127.0.0.1:${pa}`;
  const a = startNode({ dir: dirs.a, id: "node1", port: pa, peers: peersA, env: aEnv });
  const b = startNode({ dir: dirs.b, id: "node2", port: pb, peers: peersB });
  await Promise.all([ready(a), ready(b)]);
  await Promise.all([connected(a), connected(b)]);
  return { a, b, peersA, peersB };
}

test("a replica follows node 1 through a burst of votes and blocks", async () => {
  const { a, b } = await pair("burst");
  for (let i = 0; i < 25; i++) {
    await api(a, "POST", "/vote", vote());
    await api(a, "POST", "/mine");
  }
  await sameChain(a, b, "replica to reach the same tip");
  assert.strictEqual(await length(a), 26);
  assert.ok(!/not found/.test(a.log + b.log), "no reply to an unknown peer");
});

test("a node that missed blocks catches up, also over 1 MB of chain", async () => {
  const [pa, pb] = [await freePort(), await freePort()];
  const dirA = path.join(tmp, "big-a");
  const dirB = path.join(tmp, "big-b");

  // A builds a chain of about 1.5 MB while it is alone
  let a = startNode({ dir: dirA, id: "node1", port: pa });
  await ready(a);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 130; j++) await api(a, "POST", "/vote", vote(3000));
    await api(a, "POST", "/mine");
  }
  const size = JSON.stringify((await api(a, "GET", "/chain")).chain).length;
  assert.ok(size > 1024 * 1024, `chain is ${size} bytes`);
  await stopNode(a);

  // B is empty and only listens; A dials it, so the full chain has to travel
  // from A (client) to B (server), which closed the link above 1 MB before.
  const b = startNode({ dir: dirB, id: "node2", port: pb });
  await ready(b);
  a = startNode({ dir: dirA, id: "node1", port: pa, peers: `http://127.0.0.1:${pb}` });
  await ready(a);
  await connected(a);
  await api(a, "POST", "/vote", vote());
  await api(a, "POST", "/mine");
  await sameChain(a, b, "B to download the whole chain");
  assert.strictEqual(await length(b), 5);
  assert.ok(!/not found/.test(a.log + b.log));
});

test("a node that lost its data folder recovers with NODE_PRIVATE_KEY", async () => {
  const key = crypto.randomBytes(32).toString("hex");
  const env = { NODE_PRIVATE_KEY: key };
  const { a, b, peersA } = await pair("recover", env);
  for (let i = 0; i < 5; i++) {
    await api(a, "POST", "/vote", vote());
    await api(a, "POST", "/mine");
  }
  await sameChain(a, b, "replica to follow before the loss");
  const before = await tipHash(a);
  const keyBefore = (await api(a, "GET", "/node")).publicKey;
  assert.ok(!(a.log + b.log).includes(key), "the key is never logged");

  await stopNode(a);
  fs.rmSync(path.join(a.dir, "data"), { recursive: true, force: true });
  const again = startNode({ dir: a.dir, id: "node1", port: a.port, peers: peersA, env });
  await ready(again);
  assert.strictEqual((await api(again, "GET", "/node")).publicKey, keyBefore);
  await until("node 1 to get its chain back", async () => (await tipHash(again)) === before, again);
  assert.strictEqual(await length(again), 6);
  assert.ok(!again.log.includes(key));
});

test("a node refuses to start with an invalid NODE_PRIVATE_KEY", async () => {
  const node = startNode({
    dir: path.join(tmp, "badkey"),
    id: "node1",
    port: await freePort(),
    env: { NODE_PRIVATE_KEY: "not-a-key" },
  });
  const code = await new Promise((r) => node.child.once("exit", r));
  assert.strictEqual(code, 1);
  assert.match(node.log, /NODE_PRIVATE_KEY is invalid/);
});

test("POST /vote checks the vote, POST /mine records it, a relayed copy is ignored", async () => {
  const { io } = require(require.resolve("socket.io-client", { paths: [nodeDir] }));
  const port = await freePort();
  const node = startNode({ dir: path.join(tmp, "votes"), id: "node1", port });
  await ready(node);
  const post = async (body) => {
    const res = await fetch(`http://127.0.0.1:${port}/vote`, {
      method: "POST",
      headers: { "x-api-key": API_KEY, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, message: (await res.json()).message };
  };
  const good = vote();

  for (const field of Object.keys(good)) {
    const { [field]: _, ...partial } = good;
    const res = await post(partial);
    assert.strictEqual(res.status, 400, `without ${field}`);
    assert.match(res.message, /Missing or invalid vote fields/);
  }
  const forged = await post({ ...vote(), authoritySignature: good.authoritySignature });
  assert.strictEqual(forged.status, 400);
  assert.match(forged.message, /authority signature/);
  assert.strictEqual((await post(good)).status, 200);

  const peer = io(`http://127.0.0.1:${port}`, { auth: { token: API_KEY } });
  try {
    await new Promise((resolve) => peer.once("connect", resolve));
    const relay = (data) => peer.emit("message", { type: "VOTE_BROADCAST", data });
    const failures = () => node.log.split("Error adding vote").length - 1;
    const relayed = vote();
    relay(good);
    relay(relayed);
    relay(relayed);
    // Messages are handled in order, so once these three real failures are
    // logged the copies above have been handled too
    relay(undefined);
    relay(null);
    relay({ ...vote(), authoritySignature: good.authoritySignature });
    await until("the bad votes to be logged", () => failures() >= 3, node);
    assert.strictEqual(failures(), 3, "copies are not errors");

    await api(node, "POST", "/mine");
    const [block] = (await api(node, "GET", "/chain?last=1")).chain;
    assert.deepStrictEqual(
      block.data.transactions.map((tx) => tx.nullifier),
      [good.nullifier, relayed.nullifier],
    );
  } finally {
    peer.close();
    await stopNode(node);
  }
});

// A peer that stops answering heartbeats is counted as unhealthy in /metrics,
// and the count drops back to 0 once it answers again (about 60 s). Closing
// the link counts it as unhealthy straight away.
test("unhealthy peers in /metrics follow recovery and disconnects", { timeout: 150000 }, async () => {
  const { Server } = require(require.resolve("socket.io", { paths: [nodeDir] }));
  const httpServer = http.createServer();
  const fakePeer = new Server(httpServer);
  let answering = false;
  fakePeer.use((socket, next) =>
    socket.handshake.auth?.token === API_KEY ? next() : next(new Error("Unauthorized")),
  );
  fakePeer.on("connection", (socket) => {
    socket.on("message", (message) => {
      if (answering && message && message.type === "HEARTBEAT") {
        socket.emit("message", { type: "HEARTBEAT_RESPONSE", timestamp: Date.now() });
      }
    });
  });
  const fakePort = await freePort();
  await new Promise((r) => httpServer.listen(fakePort, "127.0.0.1", r));

  const port = await freePort();
  const node = startNode({
    dir: path.join(tmp, "heartbeat"),
    id: "node1",
    port,
    peers: `http://127.0.0.1:${fakePort}`,
  });
  try {
    await ready(node);
    const unhealthy = async () => {
      const text = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
      return Number(/^blockchain_unhealthy_peers\{[^}]*\} (\d+)/m.exec(text)[1]);
    };
    await until("the silent peer to be counted as unhealthy", async () => (await unhealthy()) === 1, node, 60000);

    answering = true;
    await until("the peer to recover in /metrics", async () => (await unhealthy()) === 0, node, 60000);

    await new Promise((r) => fakePeer.close(r));
    await until("the lost link to be counted as unhealthy", async () => (await unhealthy()) === 1, node, 15000);
  } finally {
    await stopNode(node);
    fakePeer.close();
  }
});
