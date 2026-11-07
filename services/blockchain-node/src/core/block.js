const crypto = require("crypto");
const EC = require("elliptic").ec;
const ec = new EC("p256");
const { MerkleTree } = require("./merkleTree");

class Block {
  constructor(index, timestamp, data, previousHash = "") {
    this.index = index;
    this.timestamp = timestamp;
    this.data = data;
    this.previousHash = previousHash;
    this.nonce = 0;
    this.validator = ""; // The node that validated this block
    this.signature = ""; // Signature of the validator

    // Merkle tree for data integrity
    this.merkleRoot = this.calculateMerkleRoot();

    // Hash must be calculated after merkleRoot
    this.hash = this.calculateHash();
  }

  /**
   * Calculate Merkle root from block data
   * @returns {string|null} - Merkle root hash or null if no data
   */
  calculateMerkleRoot() {
    if (
      !this.data ||
      !this.data.transactions ||
      !Array.isArray(this.data.transactions) ||
      this.data.transactions.length === 0
    ) {
      return null;
    }
    try {
      const tree = new MerkleTree(this.data.transactions);
      return tree.getRoot();
    } catch (error) {
      console.error("Error calculating Merkle root:", error.message);
      return null;
    }
  }

  // Unambiguous serialisation of every hashed field (the previous string
  // concatenation added index + timestamp numerically before joining)
  calculateHash() {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          this.index,
          this.timestamp,
          this.data,
          this.previousHash,
          this.nonce,
          this.merkleRoot || "",
        ]),
      )
      .digest("hex");
  }

  // Rebuild a Block instance from plain JSON (peer messages, LevelDB).
  // merkleRoot is always recomputed from the data, never trusted.
  static fromJSON(d) {
    const block = new Block(d.index, d.timestamp, d.data, d.previousHash);
    block.nonce = d.nonce;
    block.validator = d.validator || "";
    block.signature = d.signature || "";
    block.hash = d.hash;
    return block;
  }

  // Every node must start from the same genesis block, otherwise honest nodes
  // can never agree and any "longer" chain looks like a valid replacement.
  static genesis() {
    return new Block(
      0,
      Block.GENESIS_TIMESTAMP,
      { message: "Genesis Block", transactions: [] },
      "0",
    );
  }

  mineBlock(difficulty) {
    const target = Array(difficulty + 1).join("0");
    return new Promise((resolve) => {
      const tryNonce = () => {
        this.hash = this.calculateHash();
        if (this.hash.substring(0, difficulty) === target) {
          console.log(`Block mined: ${this.hash}`);
          resolve();
        } else {
          this.nonce++;
          setImmediate(tryNonce);
        }
      };
      tryNonce();
    });
  }

  signBlock(privateKey) {
    const key = ec.keyFromPrivate(privateKey, "hex");
    const hash = require("crypto")
      .createHash("sha256")
      .update(this.hash, "utf8")
      .digest();
    const sig = key.sign(hash);
    this.signature = Buffer.from(
      sig.r.toString("hex", 32) + sig.s.toString("hex", 32),
      "hex",
    ).toString("base64");
    return this.signature;
  }

  verifySignature(key) {
    try {
      const ecKey = ec.keyFromPublic(key, "hex");
      const hash = require("crypto")
        .createHash("sha256")
        .update(this.hash, "utf8")
        .digest();
      const sigBuf = Buffer.from(this.signature, "base64");
      const r = sigBuf.slice(0, 32).toString("hex");
      const s = sigBuf.slice(32, 64).toString("hex");
      return ecKey.verify(hash, { r, s });
    } catch (e) {
      return false;
    }
  }
}

// 2025-01-01T00:00:00Z — fixed so all nodes share one genesis hash
Block.GENESIS_TIMESTAMP = 1735689600000;

module.exports = Block;
