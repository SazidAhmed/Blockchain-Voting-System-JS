const express = require("express");
const { apiKeyAuth } = require("../../middleware/auth");

module.exports = function createChainRoutes(
  blockchain,
  nodeMonitor,
  peerManager,
) {
  const router = express.Router();

  // Whole chain by default (peers, scripts). Pages for the explorers:
  //   ?last=N          the newest N blocks
  //   ?from=I&limit=N  N blocks starting at index I
  // `length` is always the total number of blocks.
  router.get("/chain", apiKeyAuth, (req, res) => {
    const total = blockchain.chain.length;
    const int = (v) => (/^\d+$/.test(String(v)) ? Number(v) : null);
    const last = int(req.query.last);
    const from = int(req.query.from);
    const limit = int(req.query.limit);

    let start = 0;
    let end = total;
    if (last !== null) {
      start = Math.max(0, total - last);
    } else if (from !== null || limit !== null) {
      start = Math.min(from ?? 0, total);
      end = Math.min(total, start + (limit ?? total));
    }

    res.json({
      chain: blockchain.chain.slice(start, end),
      length: total,
      from: start,
      totalVotes: blockchain.chainNullifiers.size,
    });
  });

  router.get("/node", apiKeyAuth, (req, res) => {
    res.json({
      nodeId: process.env.NODE_ID || "node1",
      nodeType: process.env.NODE_TYPE || "validator",
      validators: Array.from(blockchain.validators.keys()),
      // This node's block-signing key (for TRUSTED_VALIDATORS pinning)
      publicKey: blockchain.validators.get(process.env.NODE_ID || "node1") || null,
      peers: peerManager.peers.size,
    });
  });

  router.get("/node/status", apiKeyAuth, (req, res) => {
    res.json(nodeMonitor.getNodeStatus());
  });

  router.get("/network/status", apiKeyAuth, (req, res) => {
    res.json(nodeMonitor.getNetworkStatus(peerManager, blockchain));
  });

  return router;
};
