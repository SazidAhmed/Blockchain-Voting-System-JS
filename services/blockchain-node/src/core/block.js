const crypto = require("crypto");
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

  // Signature: base64 of raw r||s over SHA-256 of the block hash string
  signBlock(privateKey) {
    this.signature = crypto
      .sign("sha256", Buffer.from(this.hash, "utf8"), {
        key: Block.privateKeyObject(privateKey),
        dsaEncoding: "ieee-p1363",
      })
      .toString("base64");
    return this.signature;
  }

  verifySignature(publicKeyHex) {
    try {
      const sig = Buffer.from(this.signature, "base64");
      if (sig.length !== 64) return false;
      return crypto.verify(
        "sha256",
        Buffer.from(this.hash, "utf8"),
        { key: Block.publicKeyObject(publicKeyHex), dsaEncoding: "ieee-p1363" },
        sig,
      );
    } catch (e) {
      return false;
    }
  }

  // Parsed keys are cached: validating a long chain verifies thousands of
  // signatures with the same few keys.
  static privateKeyObject(privateKeyHex) {
    // Keys written by the old elliptic library may lack leading zeros
    const d = String(privateKeyHex).padStart(64, "0");
    let key = Block.keyCache.get("priv:" + d);
    if (!key) {
      const pub = Buffer.from(Block.publicKeyFor(d), "hex");
      key = crypto.createPrivateKey({
        key: {
          kty: "EC",
          crv: "P-256",
          d: Buffer.from(d, "hex").toString("base64url"),
          x: pub.subarray(1, 33).toString("base64url"),
          y: pub.subarray(33, 65).toString("base64url"),
        },
        format: "jwk",
      });
      Block.cacheKey("priv:" + d, key);
    }
    return key;
  }

  // publicKeyHex is the uncompressed point "04" + x + y
  static publicKeyObject(publicKeyHex) {
    const hex = String(publicKeyHex).toLowerCase();
    let key = Block.keyCache.get("pub:" + hex);
    if (!key) {
      if (!/^04[0-9a-f]{128}$/.test(hex)) throw new Error("invalid public key");
      const raw = Buffer.from(hex, "hex");
      key = crypto.createPublicKey({
        key: {
          kty: "EC",
          crv: "P-256",
          x: raw.subarray(1, 33).toString("base64url"),
          y: raw.subarray(33, 65).toString("base64url"),
        },
        format: "jwk",
      });
      Block.cacheKey("pub:" + hex, key);
    }
    return key;
  }

  static cacheKey(id, key) {
    if (Block.keyCache.size >= 64) Block.keyCache.clear();
    Block.keyCache.set(id, key);
  }

  // New signing keypair in the stored format { privateKey: 64 hex, publicKey: "04..." hex }
  static generateKeyPair() {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.generateKeys();
    return {
      privateKey: ecdh.getPrivateKey("hex").padStart(64, "0"),
      publicKey: ecdh.getPublicKey("hex"),
    };
  }

  // Public key for a private key, as stored
  static publicKeyFor(privateKeyHex) {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(String(privateKeyHex).padStart(64, "0"), "hex"));
    return ecdh.getPublicKey("hex");
  }
}

Block.keyCache = new Map();

// 2025-01-01T00:00:00Z — fixed so all nodes share one genesis hash
Block.GENESIS_TIMESTAMP = 1735689600000;

module.exports = Block;
