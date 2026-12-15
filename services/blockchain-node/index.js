const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const crypto = require("crypto");
const http = require("http");
const socketIo = require("socket.io");
const Blockchain = require("./src/core/blockchain");
const { PeerManager, MessageTypes } = require("./src/network/peerManager");
const NodeMonitor = require("./src/monitoring/nodeMonitor");
const PrometheusMetrics = require("./src/monitoring/prometheusMetrics");
const SecurityMonitor = require("./src/security/securityMonitor");
const { apiKeyAuth } = require("./middleware/auth");

const createChainRoutes = require("./src/routes/chain");
const createVotesRoutes = require("./src/routes/votes");
const createMerkleRoutes = require("./src/routes/merkle");
const createSecurityRoutes = require("./src/routes/security");
const createMetricsRoutes = require("./src/routes/metrics");

// Get node ID from environment or use default
// Refuse to start with a missing or placeholder API key (the .env.example value is public)
{
  const key = process.env.BLOCKCHAIN_API_KEY || "";
  if (!key || /change[-_]?me/i.test(key) || key.length < 16) {
    console.error(
      "FATAL: BLOCKCHAIN_API_KEY is missing, too short (<16), or a placeholder.",
    );
    console.error(
      "Run `bash infra/scripts/generate-secrets.sh .env` to generate secrets.",
    );
    process.exit(1);
  }
  try {
    require("./src/core/voteAuthority").assertConfigured();
  } catch (err) {
    console.error(`FATAL: ${err.message} (base64 SPKI DER, P-256)`);
    process.exit(1);
  }
  try {
    Blockchain.nodePrivateKeyFromEnv();
  } catch (err) {
    console.error(`FATAL: ${err.message}`);
    process.exit(1);
  }
}

const nodeId = process.env.NODE_ID || "node1";
const nodeType = process.env.NODE_TYPE || "validator";
const PORT = process.env.PORT || 3001;

// Create express app
const app = express();
app.disable("x-powered-by");
app.use(helmet({ hsts: { maxAge: 31536000, includeSubDomains: true } }));
app.use(express.json());

// Root discovery route — dev only
if (process.env.NODE_ENV !== "production") {
  app.get("/", (req, res) => {
    res.json({
      service: "Blockchain Node",
      nodeId,
      nodeType,
      port: PORT,
      endpoints: {
        chain: "/chain",
        node: "/node",
        peers: "/peers",
        metrics: "/metrics",
        vote: "/vote",
        mine: "/mine",
        merkle: "/merkle/stats",
        elections: "/elections/:electionId/results",
        nullifier: "/nullifier/:nullifier",
        security: "/security/status",
      },
    });
  });
}

const nodeAllowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
if (nodeAllowedOrigins.length === 0) {
  nodeAllowedOrigins.push(process.env.BACKEND_URL || "http://localhost:3000");
  nodeAllowedOrigins.push(process.env.FRONTEND_URL || "http://localhost:5173");
  nodeAllowedOrigins.push("http://localhost:5174");
}

// Public health endpoint (used by Docker healthchecks — no auth required)
app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok", nodeId, timestamp: Date.now() });
});
app.use(
  cors({
    origin: function (origin, callback) {
      if (!origin) return callback(null, true);
      if (nodeAllowedOrigins.indexOf(origin) !== -1)
        return callback(null, true);
      callback(new Error("Not allowed by CORS"));
    },
    credentials: true,
  }),
);

// Create HTTP server
const server = http.createServer(app);

// Initialize Socket.io for P2P communication
const io = socketIo(server, {
  // A full-chain message easily exceeds the 1 MB default, which closes the
  // link. Peers are authenticated by API key.
  maxHttpBufferSize: 100 * 1024 * 1024,
  cors: {
    origin: process.env.PEERS ? process.env.PEERS.split(",") : [],
    methods: ["GET", "POST"],
  },
});

// Initialize blockchain
const blockchain = new Blockchain(nodeId);

// Initialize PeerManager
const peerManager = new PeerManager(nodeId, nodeType);

// Initialize NodeMonitor
const nodeMonitor = new NodeMonitor(nodeId, nodeType);

// Initialize Prometheus Metrics
const metrics = new PrometheusMetrics(nodeId, nodeType, blockchain);

// Initialize Security Modules
const securityMonitor = new SecurityMonitor({ nodeId });

// Load or create persistent node keypair (C-02 — never regenerate on restart)
let nodeKeyPair;
const nodeReady = blockchain
  .getOrCreateNodeKey()
  .then((kp) => {
    nodeKeyPair = kp;
    blockchain.registerValidator(nodeId, kp.publicKey);
    peerManager.setIdentity({ publicKey: kp.publicKey });
  })
  .catch((err) => {
    console.error("FATAL: failed to initialise node:", err.message);
    process.exit(1);
  });

// Identity announced to peers; the public key lets them verify our blocks
function nodeIdentity() {
  return {
    nodeId,
    nodeType,
    publicKey: nodeKeyPair && nodeKeyPair.publicKey,
    timestamp: Date.now(),
  };
}

// Listen for peer manager events
peerManager.on("peer_connected", (data) => {
  console.log(`[PEER] Connected: ${data.nodeId}`);
  const stats = peerManager.getStats();
  metrics.updatePeerMetrics(
    stats.peers || [],
    stats.healthyPeers,
    stats.unhealthyPeers,
  );
});

peerManager.on("peer_message", (data) => receive(data.nodeId, data.message));

peerManager.on("peer_unhealthy", (data) => {
  console.warn(`[PEER] Unhealthy: ${data.nodeId} - ${data.reason}`);
  const stats = peerManager.getStats();
  metrics.updatePeerMetrics(
    stats.peers || [],
    stats.healthyPeers,
    stats.unhealthyPeers,
  );
});

// Socket.io connection handling
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  const expected = process.env.BLOCKCHAIN_API_KEY;
  if (!expected) {
    return next(new Error("Server misconfigured: BLOCKCHAIN_API_KEY not set"));
  }
  if (
    !token ||
    token.length !== expected.length ||
    !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(expected))
  ) {
    return next(new Error("Unauthorized peer connection"));
  }
  next();
});

io.on("connection", (socket) => {
  console.log("New peer connected");

  socket.on("message", (message) => {
    console.log(`Received message: ${message && message.type}`);
    receive(socket, message);
  });

  socket.on("disconnect", () => {
    console.log("Peer disconnected");
    chainRequestDeadline.delete(socket);
  });

  // Identity first, so the peer can verify our blocks before it sees the chain
  socket.emit("message", { type: MessageTypes.NODE_JOIN, data: nodeIdentity() });
  socket.emit("message", { type: "CHAIN", data: blockchain.chain });
});

// Chain, vote, block and join messages are handled strictly one after another:
// two blocks arriving together must not both be compared with the old tip.
// Heartbeats skip the queue. A failing message never stops the queue.
let inbox = Promise.resolve();
function receive(senderId, message) {
  const run = () =>
    handleMessage(senderId, message).catch((err) =>
      console.error("Error handling peer message:", err.message),
    );
  const type = message && message.type;
  if (type === MessageTypes.HEARTBEAT || type === MessageTypes.HEARTBEAT_RESPONSE) {
    run();
  } else {
    inbox = inbox.then(run);
  }
}

// senderId is a node id for links we dialled and a socket for incoming links
function reply(senderId, message) {
  if (senderId && typeof senderId.emit === "function") {
    senderId.emit("message", message);
  } else {
    peerManager.sendToPeer(senderId, message);
  }
}

// One outstanding chain request per peer. If the answer never comes, the
// request may be repeated after the deadline.
const CHAIN_REQUEST_TIMEOUT_MS = 15000;
const chainRequestDeadline = new Map();
function requestChain(senderId) {
  if (chainRequestDeadline.get(senderId) > Date.now()) return;
  chainRequestDeadline.set(senderId, Date.now() + CHAIN_REQUEST_TIMEOUT_MS);
  reply(senderId, { type: MessageTypes.CHAIN_REQUEST, timestamp: Date.now() });
}

// Handle messages from peers and socket connections
async function handleMessage(senderId, message) {
  if (!message || !message.type) {
    console.warn("Invalid message received");
    return;
  }

  if (securityMonitor.isQuarantined(senderId)) {
    console.warn(`Blocked message from quarantined peer: ${senderId}`);
    return;
  }

  switch (message.type) {
    case MessageTypes.NODE_JOIN: {
      const joinId = message.data && message.data.nodeId;
      console.log(`[MSG] Node join: ${joinId}`);
      if (joinId && joinId !== nodeId && message.data.publicKey) {
        if (blockchain.registerValidator(joinId, message.data.publicKey)) {
          console.log(`[MSG] Validator key trusted for ${joinId}`);
        } else {
          console.warn(
            `[SECURITY] Refused validator key for ${joinId} (not pinned, or differs from the trusted key)`,
          );
        }
      }
      if (joinId && typeof senderId === "object") {
        if (
          !peerManager.peers.has(message.data.nodeId) ||
          !peerManager.peers.get(message.data.nodeId)?.socket?.connected
        ) {
          peerManager.addPeer(message.data.nodeId, senderId, {
            nodeId: message.data.nodeId,
            port: "unknown",
          });
        }
      }
      break;
    }

    case "CHAIN":
    case MessageTypes.CHAIN_RESPONSE:
      chainRequestDeadline.delete(senderId);
      await acceptPeerChain(message.data);
      break;

    case MessageTypes.CHAIN_REQUEST:
      reply(senderId, {
        type: MessageTypes.CHAIN_RESPONSE,
        data: blockchain.chain,
        timestamp: Date.now(),
      });
      break;

    case MessageTypes.HEARTBEAT:
      reply(senderId, {
        type: MessageTypes.HEARTBEAT_RESPONSE,
        timestamp: Date.now(),
      });
      break;

    case MessageTypes.HEARTBEAT_RESPONSE:
      if (senderId && typeof senderId.emit === "function") {
        for (const [nid, peer] of peerManager.peers) {
          if (peer.socket === senderId) {
            peerManager.handleHeartbeatResponse(nid);
            break;
          }
        }
      } else {
        peerManager.handleHeartbeatResponse(senderId);
      }
      break;

    case MessageTypes.VOTE_BROADCAST:
      console.log("[MSG] Received vote broadcast");
      const voteAnomalies = securityMonitor.analyzeVote(message.data, senderId);
      if (
        voteAnomalies.some(
          (a) => a.severity === "critical" || a.severity === "high",
        )
      ) {
        console.warn(
          `[SECURITY] Suspicious vote from ${senderId}, quarantining`,
        );
        securityMonitor.quarantinePeer(senderId, "SUSPICIOUS_VOTE");
        break;
      }
      try {
        const { transaction } = blockchain.addVoteTransaction(message.data);
        await blockchain.savePending();
        nodeMonitor.recordVoteProcessed();
        metrics.recordVoteProcessed();
        peerManager.broadcastVote(transaction);
      } catch (error) {
        console.error("Error adding vote:", error.message);
      }
      break;

    case MessageTypes.BLOCK_BROADCAST:
      console.log("[MSG] Received block broadcast");
      const receivedBlock = message.data;
      const blockAnomalies = securityMonitor.analyzeBlock(
        receivedBlock,
        senderId,
      );
      if (blockAnomalies.some((a) => a.severity === "critical")) {
        console.warn(
          `[SECURITY] Critical anomalies in block from ${senderId}, rejecting`,
        );
        break;
      }
      if (
        receivedBlock &&
        Number.isSafeInteger(receivedBlock.index) &&
        receivedBlock.index > blockchain.getLatestBlock().index + 1
      ) {
        // We are behind: ask the sender for its full chain (validated on receipt)
        requestChain(senderId);
        break;
      }
      if (await blockchain.addBlock(receivedBlock)) {
        nodeMonitor.recordBlockProduced(receivedBlock);
        nodeMonitor.updateChainHeight(blockchain.chain.length);
        metrics.recordBlockReceived(receivedBlock);
        peerManager.broadcastBlock(receivedBlock);
        console.log("New block added to chain");
      }
      break;

    default:
      console.log(`[MSG] Unknown message type: ${message.type}`);
  }
}

// Accept a peer's chain only if it is longer, fully valid (genesis, linkage,
// hashes, proof of work, validator signatures, vote-authority signatures,
// unique nullifiers) and keeps every vote we already hold.
async function acceptPeerChain(receivedChain) {
  const { accepted, reason } = await blockchain.replaceChain(receivedChain);
  if (accepted) {
    nodeMonitor.updateChainHeight(blockchain.chain.length);
    console.log("Chain synchronized");
  } else if (reason !== "not longer than local chain") {
    console.warn(`[SECURITY] Rejected peer chain: ${reason}`);
  }
}

// ==================== ROUTE MODULES ====================

app.use("/", createChainRoutes(blockchain, nodeMonitor, peerManager));
app.use(
  "/",
  createVotesRoutes(
    blockchain,
    nodeMonitor,
    metrics,
    peerManager,
    () => nodeKeyPair,
  ),
);
app.use("/", createMerkleRoutes(blockchain));
app.use("/", createSecurityRoutes(securityMonitor));
app.use("/", createMetricsRoutes(nodeMonitor, metrics));

// ==================== REMAINING ROUTES ====================

// Only /health, / and the Prometheus metrics are open. Everything else,
// including read-only views of votes and peers, needs the API key: the
// backend is the only client.
app.get("/peers", apiKeyAuth, (req, res) => {
  res.json(peerManager.getStats());
});

app.get("/peers/discovery-status", apiKeyAuth, (req, res) => {
  const stats = peerManager.getStats();
  const peersEnv = process.env.PEERS
    ? process.env.PEERS.split(",").filter((p) => p.trim())
    : [];

  res.json({
    discoveryEnabled: !!process.env.PEERS,
    configuredPeers: peersEnv.length,
    connectedPeers: stats.totalPeers,
    healthyPeers: stats.healthyPeers,
    unhealthyPeers: stats.unhealthyPeers,
    peerDetails: stats.peers,
    configuredPeerUrls: peersEnv,
    timestamp: Date.now(),
  });
});

app.get("/elections/:electionId/results", apiKeyAuth, (req, res) => {
  const electionId = req.params.electionId;
  // Strip any identity fields that legacy (pre-authority) transactions carried
  const votes = blockchain
    .getElectionVotes(electionId)
    .map(({ voterId, publicKey, signature, ...safe }) => safe);

  res.json({
    electionId: electionId,
    voteCount: votes.length,
    votes: votes,
  });
});

// Number of mined votes for an election, counted from the same set as the
// results above but without sending the votes.
app.get("/elections/:electionId/vote-count", apiKeyAuth, (req, res) => {
  const electionId = req.params.electionId;
  res.json({
    electionId: electionId,
    voteCount: blockchain.getElectionVotes(electionId).length,
  });
});

app.get("/nullifier/:nullifier", apiKeyAuth, (req, res) => {
  const nullifier = req.params.nullifier;
  const isUsed = blockchain.isNullifierUsed(nullifier);

  res.json({
    nullifier: nullifier,
    isUsed: isUsed,
  });
});

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: "Not Found",
    message: `${req.method} ${req.originalUrl} does not exist`,
    status: 404,
    availableEndpoints: [
      "GET /health",
      "GET /chain",
      "GET /node",
      "GET /peers",
      "POST /mine",
      "POST /vote",
      "GET /elections/:electionId/results",
      "GET /elections/:electionId/vote-count",
    ],
  });
});

// Global error handler (C-08)
app.use((err, req, res, next) => {
  console.error("Unhandled error:", err);
  res.status(500).json({
    error: "Internal Server Error",
    status: 500,
  });
});

// Start serving and dialling peers only once the node key is loaded,
// so every handshake can announce our block-signing key.
nodeReady.then(() => {
// Start the server
const serverInstance = server.listen(PORT, () => {
  console.log(`
╔════════════════════════════════════════════╗
║  Blockchain Node Server Started            ║
╠════════════════════════════════════════════╣
║  Node ID: ${nodeId.padEnd(40)} ║
║  Node Type: ${nodeType.padEnd(37)} ║
║  Port: ${PORT.toString().padEnd(39)} ║
║  Timestamp: ${new Date().toISOString()} ║
╚════════════════════════════════════════════╝
    `);
});

serverInstance.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(
      `FATAL: Port ${PORT} is already in use. Is another blockchain node running?`,
    );
    process.exit(1);
  }
  console.error("Server error:", err.message);
  process.exit(1);
});

// Connect to peer nodes if specified
if (process.env.PEERS) {
  const peers = process.env.PEERS.split(",").filter((p) => p.trim());
  console.log(
    `\n🔗 PEER DISCOVERY: Attempting to connect to ${peers.length} peers...`,
  );
  console.log(`📍 Configured peers: ${peers.join(", ")}\n`);

  let connectionIndex = 0;
  peers.forEach((peerUrl) => {
    const cleanUrl = peerUrl.trim();
    if (cleanUrl) {
      const delay = connectionIndex * 2000;
      setTimeout(() => {
        const peerHost = cleanUrl.split("//")[1];
        const nodeIdFromHost = peerHost
          ? peerHost.split(":")[0]
          : `peer_${cleanUrl}`;

        console.log(
          `[${connectionIndex + 1}/${peers.length}] Connecting to ${cleanUrl}...`,
        );

        peerManager
          .connectToPeer(cleanUrl, {
            nodeId: nodeIdFromHost,
            port: cleanUrl.split(":").pop(),
          })
          .then(() => {
            console.log(
              `✅ [${connectionIndex + 1}/${peers.length}] Successfully connected to ${cleanUrl}`,
            );
          })
          .catch((err) => {
            console.error(
              `❌ [${connectionIndex + 1}/${peers.length}] Failed to connect to ${cleanUrl}: ${err.message}`,
            );
          });
      }, delay);
      connectionIndex++;
    }
  });

  setTimeout(
    () => {
      console.log("\n📊 PEER DISCOVERY STATUS:");
      const stats = peerManager.getStats();
      console.log(
        `   Connected peers: ${stats.healthyPeers + stats.unhealthyPeers}/${peers.length}`,
      );
      console.log(`   Healthy: ${stats.healthyPeers}`);
      console.log(`   Unhealthy: ${stats.unhealthyPeers}`);
      if (stats.peers && stats.peers.length > 0) {
        console.log("   Peer details:");
        stats.peers.forEach((p) => {
          console.log(`     - ${p.nodeId}: ${p.health?.status || "unknown"}`);
        });
      }
      console.log("");
    },
    peers.length * 2000 + 1000,
  );
} else {
  console.log("⚠️  No peers configured (PEERS environment variable not set)");
}

// Graceful shutdown
});

// Docker stops containers with SIGTERM; Ctrl+C sends SIGINT
async function shutdown() {
  console.log("\nShutting down gracefully...");
  // Blocks are written when they are added; only the pending pool is saved here
  await blockchain
    .savePending()
    .catch((err) => console.error("Error saving pending pool:", err.message));
  peerManager.shutdown();
  securityMonitor.destroy();
  const forceExit = setTimeout(() => {
    console.error("Forced exit after timeout");
    process.exit(1);
  }, 10000);
  server.close(() => {
    clearTimeout(forceExit);
    console.log("Server closed");
    process.exit(0);
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

module.exports = { app, server, blockchain, peerManager, nodeMonitor };
