const express = require("express");
const { apiKeyAuth } = require("../../middleware/auth");
const { voteLimiter } = require("../../middleware/rateLimiter");

module.exports = function createVotesRoutes(
  blockchain,
  nodeMonitor,
  metrics,
  peerManager,
  getNodeKeyPair,
) {
  const router = express.Router();
  const nodeId = process.env.NODE_ID || "node1";

  // Accepts only vote-authority-signed transactions from the backend.
  // No voter identity (user ID, voter public key, voter signature) is stored.
  router.post("/vote", apiKeyAuth, voteLimiter, async (req, res) => {
    const vote = req.body || {};

    if (
      typeof vote.electionId !== "string" ||
      typeof vote.nullifier !== "string" ||
      typeof vote.encryptedBallot !== "string" ||
      typeof vote.authoritySignature !== "string" ||
      !Number.isSafeInteger(vote.timestamp)
    ) {
      return res.status(400).json({
        message:
          "Missing or invalid vote fields (electionId, nullifier, encryptedBallot, timestamp, authoritySignature)",
      });
    }

    let accepted;
    try {
      accepted = blockchain.addVoteTransaction(vote);
    } catch (error) {
      return res.status(400).json({ message: error.message });
    }

    try {
      const { blockIndex, transaction } = accepted;
      // Durable before we answer: the backend records the voter as "voted"
      // on this response
      await blockchain.savePending();
      nodeMonitor.recordVoteProcessed();
      metrics.recordVoteProcessed();

      peerManager.broadcastVote(transaction);

      res.json({
        message: `Vote will be added to Block ${blockIndex}`,
        receipt: {
          transactionHash: transaction.transactionHash,
          timestamp: transaction.timestamp,
          blockIndex,
        },
      });
    } catch (error) {
      console.error("Failed to store pending vote:", error.message);
      res.status(500).json({ message: "Vote could not be stored" });
    }
  });

  router.post("/transactions/new", apiKeyAuth, async (req, res) => {
    const transaction = req.body;

    if (
      !transaction ||
      typeof transaction !== "object" ||
      typeof transaction.fromAddress !== "string" ||
      typeof transaction.toAddress !== "string" ||
      !(typeof transaction.amount === "number" && transaction.amount > 0)
    ) {
      return res.status(400).json({
        message:
          "Transaction body required with fromAddress, toAddress, and numeric amount",
      });
    }

    try {
      const index = blockchain.addTransaction(transaction);
      await blockchain.savePending();
      nodeMonitor.recordTransactionProcessed();
      metrics.recordTransactionProcessed(0);

      peerManager.broadcastMessage({
        type: "TRANSACTION",
        data: transaction,
        timestamp: Date.now(),
      });

      res.json({ message: `Transaction will be added to Block ${index}` });
    } catch (error) {
      res.status(400).json({ message: error.message });
    }
  });

  router.post("/mine", apiKeyAuth, async (req, res) => {
    try {
      if (blockchain.pendingTransactions.length < 1) {
        return res.json({
          message: "No pending votes",
          pendingCount: 0,
        });
      }
      const { block: newBlock, pendingSnapshot } =
        await blockchain.createBlock(nodeId);
      const nodeKeyPair = getNodeKeyPair();
      if (!nodeKeyPair) {
        return res
          .status(503)
          .json({ message: "Node key not ready, retry shortly" });
      }
      newBlock.signBlock(nodeKeyPair.privateKey);

      if (await blockchain.addBlock(newBlock, nodeId, newBlock.signature)) {
        await blockchain.commitBlock(newBlock, pendingSnapshot);
        nodeMonitor.recordBlockProduced(newBlock);
        nodeMonitor.updateChainHeight(blockchain.chain.length);

        metrics.recordBlockCreated(newBlock);

        peerManager.broadcastBlock(newBlock);

        res.json({
          message: "New block forged",
          block: newBlock,
        });
      } else {
        res.status(500).json({ message: "Error adding block to chain" });
      }
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  });

  return router;
};
