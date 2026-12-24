const crypto = require("crypto");

/**
 * Merkle Tree Implementation for Blockchain Voting System
 *
 * A Merkle tree (or hash tree) is a tree in which every leaf node is labelled with the
 * cryptographic hash of a data block, and every non-leaf node is labelled with the
 * cryptographic hash of the labels of its child nodes.
 *
 * The root goes into the block hash, so changing any transaction is detected.
 */

class MerkleNode {
  /**
   * Creates a new Merkle Tree Node
   * @param {string} hash - The hash value of this node
   * @param {MerkleNode|null} left - Left child node
   * @param {MerkleNode|null} right - Right child node
   */
  constructor(hash, left = null, right = null) {
    this.hash = hash;
    this.left = left;
    this.right = right;
  }

  /**
   * Check if this node is a leaf node (has no children)
   * @returns {boolean}
   */
  isLeaf() {
    return this.left === null && this.right === null;
  }
}

class MerkleTree {
  /**
   * Creates a new Merkle Tree from an array of data
   * @param {Array} data - Array of data items (votes, transactions, etc.)
   */
  constructor(data) {
    if (!data || data.length === 0) {
      throw new Error("Cannot create Merkle tree from empty data");
    }

    this.leaves = [];
    this.root = null;
    this.build(data);
  }

  /**
   * Hash a single piece of data using SHA-256
   * @param {*} data - Data to hash (will be JSON stringified)
   * @returns {string} - Hex string of the hash
   */
  hash(data) {
    const dataString = typeof data === "string" ? data : JSON.stringify(data);
    return crypto.createHash("sha256").update(dataString, "utf8").digest("hex");
  }

  /**
   * Combine two hashes to create a parent hash
   * @param {string} leftHash - Left child hash
   * @param {string} rightHash - Right child hash
   * @returns {string} - Combined hash
   */
  combineHashes(leftHash, rightHash) {
    return this.hash(leftHash + rightHash);
  }

  /**
   * Build the Merkle tree from data
   * @param {Array} data - Array of data items
   */
  build(data) {
    // Step 1: Create leaf nodes from data
    this.leaves = data.map((item) => {
      const itemHash = this.hash(item);
      return new MerkleNode(itemHash);
    });

    // Step 2: Build tree bottom-up
    let currentLevel = this.leaves;

    while (currentLevel.length > 1) {
      const nextLevel = [];

      // Process pairs of nodes
      for (let i = 0; i < currentLevel.length; i += 2) {
        const left = currentLevel[i];
        const right =
          i + 1 < currentLevel.length ? currentLevel[i + 1] : currentLevel[i]; // Duplicate last node if odd number

        const parentHash = this.combineHashes(left.hash, right.hash);
        const parentNode = new MerkleNode(parentHash, left, right);
        nextLevel.push(parentNode);
      }

      currentLevel = nextLevel;
    }

    // Step 3: Set root
    this.root = currentLevel[0];
  }

  /**
   * Get the Merkle root hash
   * @returns {string} - Root hash of the tree
   */
  getRoot() {
    return this.root ? this.root.hash : null;
  }

  /**
   * Get the depth of the tree
   * @returns {number} - Tree depth (0 for single node)
   */
  getDepth() {
    const countDepth = (node) => {
      if (!node || node.isLeaf()) {
        return 0;
      }
      return 1 + Math.max(countDepth(node.left), countDepth(node.right));
    };
    return countDepth(this.root);
  }

  /**
   * Get tree statistics
   * @returns {Object} - Tree statistics
   */
  getStats() {
    return {
      depth: this.getDepth(),
      proofSize: Math.ceil(Math.log2(this.leaves.length)), // Theoretical proof size in hashes
    };
  }

  /**
   * Create a Merkle tree from vote transactions
   * @param {Array} votes - Array of vote objects
   * @returns {MerkleTree} - Merkle tree containing votes
   */
  static fromVotes(votes) {
    if (!votes || votes.length === 0) {
      throw new Error("Cannot create Merkle tree from empty votes");
    }

    // Create simplified vote data for tree (only essential fields)
    const voteData = votes.map((vote) => ({
      transactionHash: vote.transactionHash,
      nullifier: vote.nullifier,
      electionId: vote.electionId,
      timestamp: vote.timestamp,
    }));

    return new MerkleTree(voteData);
  }
}

module.exports = {
  MerkleTree,
};
