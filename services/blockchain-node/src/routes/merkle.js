const express = require("express");
const { MerkleTree } = require("../core/merkleTree");
const { apiKeyAuth } = require("../../middleware/auth");

module.exports = function createMerkleRoutes(blockchain) {
  const router = express.Router();

  router.get("/merkle/stats", apiKeyAuth, (req, res) => {
    try {
      const elections = new Set();

      blockchain.chain.forEach((block) => {
        if (
          block.data?.transactions &&
          Array.isArray(block.data.transactions)
        ) {
          block.data.transactions.forEach((tx) => {
            if (tx.electionId) {
              elections.add(tx.electionId);
            }
          });
        }
      });

      const stats = [];

      elections.forEach((electionId) => {
        const votes = blockchain.getElectionVotes(electionId);
        if (votes.length > 0) {
          const tree = MerkleTree.fromVotes(votes);
          const treeStats = tree.getStats();

          stats.push({
            electionId: electionId,
            merkleRoot: tree.getRoot(),
            voteCount: votes.length,
            treeDepth: treeStats.depth,
            avgProofSize: treeStats.proofSize,
          });
        }
      });

      res.json({
        totalElections: stats.length,
        elections: stats,
        timestamp: Date.now(),
      });
    } catch (error) {
      res.status(500).json({
        error: "Error calculating Merkle statistics",
        message: error.message,
      });
    }
  });

  return router;
};
