const Block = require("./block");
const {
  verifyAuthoritySignature,
  computeTransactionHash,
} = require("./voteAuthority");

const level = require("levelup");
const leveldown = require("leveldown");

// Force writes to disk: a vote confirmed to the backend must survive power loss
const SYNC = { sync: true };

const blockKey = (index) => `block:${String(index).padStart(12, "0")}`;

// Blocks may not claim a timestamp further than this into the future
const MAX_BLOCK_CLOCK_SKEW_MS = 2 * 60 * 1000;

// TRUSTED_VALIDATORS="node1=<pubhex>,node2=<pubhex>" pins validator keys.
// When unset, keys are learned on first use from the authenticated peer
// handshake and can never be replaced afterwards.
function parseTrustedValidators(raw) {
  if (!raw || !raw.trim()) return null;
  const pinned = new Map();
  for (const entry of raw.split(",")) {
    const [id, key] = entry.split("=").map((x) => (x || "").trim());
    if (id && /^04[0-9a-f]{128}$/i.test(key)) pinned.set(id, key.toLowerCase());
  }
  return pinned;
}

class Blockchain {
  constructor(nodeId = "node1") {
    this.chain = [];
    this.pendingTransactions = [];
    this.difficulty = 2;
    this.nodeId = nodeId;
    this.validators = new Map();
    this.pinnedValidators = parseTrustedValidators(process.env.TRUSTED_VALIDATORS);
    // Nullifiers on the chain, and on the chain + pending pool
    this.chainNullifiers = new Set();
    this.usedNullifiers = new Set();
    this.electionVoteIndex = new Map();

    // Initialize database for persistence
    this.db = level(leveldown(`./data/${nodeId}`));

    this.ready = this.init();
  }

  // Storage layout: one LevelDB key per block ("block:<index>") plus
  // "height". Saving a new block writes that block only; the chain used to be
  // one value that was rewritten in full for every vote.
  async dbGet(key) {
    try {
      return await this.db.get(key);
    } catch (error) {
      if (error.notFound) return undefined;
      throw error;
    }
  }

  // Read errors are fatal on purpose: starting from genesis on top of an
  // unreadable ledger would fork this node away from its own history.
  async loadChain() {
    const height = await this.dbGet("height");
    if (height === undefined) {
      const legacy = await this.dbGet("chain");
      if (legacy === undefined) {
        console.log("No existing blockchain found, using genesis block");
        return;
      }
      // Ledger written by an older version (whole chain under one key)
      this.chain = JSON.parse(String(legacy)).map((d) => Block.fromJSON(d));
      await this.saveBlocks(0);
      await this.db.del("chain");
      console.log("Blockchain converted to per-block storage");
      return;
    }
    // LevelDB returns Buffers
    for (let i = 0; i < Number(String(height)); i++) {
      this.chain.push(
        Block.fromJSON(JSON.parse(String(await this.db.get(blockKey(i))))),
      );
    }
    console.log("Blockchain loaded from database");
  }

  // Persist blocks from `fromIndex` to the tip, atomically with the height
  async saveBlocks(fromIndex) {
    const batch = this.db.batch();
    for (let i = fromIndex; i < this.chain.length; i++) {
      batch.put(blockKey(i), JSON.stringify(this.chain[i]));
    }
    batch.put("height", String(this.chain.length));
    await batch.write(SYNC);
  }

  async init() {
    await this.loadChain();
    if (this.chain.length === 0) {
      this.createGenesisBlock();
      await this.saveBlocks(0);
    }
    if (this.chain[0].hash !== Block.genesis().hash) {
      throw new Error(
        "Stored ledger was created with an incompatible genesis block or hash format. " +
          "Reset this node's data directory (docker compose ... down -v) and restart.",
      );
    }
    await this.loadPending();
    this.rebuildVoteIndex();
  }

  // The pending pool must survive a restart: the backend marks a voter as
  // "voted" as soon as this node accepts the vote, before it is mined. A pool
  // kept only in memory silently dropped those votes from the count.
  async loadPending() {
    try {
      const saved = JSON.parse(await this.db.get("pending"));
      // Re-check every transaction exactly as on arrival
      this.pendingTransactions = (Array.isArray(saved) ? saved : []).filter(
        (tx) => Blockchain.checkVoteTx(tx) === null,
      );
    } catch (error) {
      if (!error.notFound) {
        console.error("Error loading pending transactions:", error.message);
      }
    }
  }

  async savePending() {
    await this.db.put("pending", JSON.stringify(this.pendingTransactions), SYNC);
  }

  // Add one block's votes to the per-election index and the nullifier sets
  indexBlock(block) {
    for (const tx of (block.data && block.data.transactions) || []) {
      if (tx.type === "VOTE" && tx.electionId) {
        if (!this.electionVoteIndex.has(tx.electionId)) {
          this.electionVoteIndex.set(tx.electionId, []);
        }
        this.electionVoteIndex.get(tx.electionId).push(tx);
        if (tx.nullifier) {
          this.chainNullifiers.add(tx.nullifier);
          this.usedNullifiers.add(tx.nullifier);
        }
      }
    }
  }

  // Drop pending votes that are already on the chain; keep the rest reserved
  prunePending() {
    this.pendingTransactions = this.pendingTransactions.filter(
      (tx) => tx.type !== "VOTE" || !this.chainNullifiers.has(tx.nullifier),
    );
  }

  // Rebuild the per-election vote index AND the nullifier sets from the
  // whole chain (plus still-pending votes). Runs after a load or a chain
  // replacement, otherwise a restart forgets which nullifiers voted. A single
  // new block is added with indexBlock() instead.
  rebuildVoteIndex() {
    this.electionVoteIndex = new Map();
    this.chainNullifiers = new Set();
    this.usedNullifiers = new Set();
    for (const block of this.chain) this.indexBlock(block);
    this.prunePending();
    for (const tx of this.pendingTransactions) {
      if (tx.type === "VOTE" && tx.nullifier) this.usedNullifiers.add(tx.nullifier);
    }
  }

  createGenesisBlock() {
    this.chain.push(Block.genesis());
  }

  getLatestBlock() {
    return this.chain[this.chain.length - 1];
  }

  // ── Validation ──────────────────────────────────────────────────────

  // Full check of `candidate` as the successor of `previous`.
  // `seenNullifiers` holds vote nullifiers already on the chain before this
  // block; it is updated with this block's nullifiers when the block is valid.
  // Returns an error string, or null when valid.
  validateBlock(candidate, previous, seenNullifiers, now = Date.now()) {
    if (!candidate || typeof candidate !== "object") return "block is not an object";
    if (candidate.index !== previous.index + 1) return "invalid index";
    if (candidate.previousHash !== previous.hash) return "invalid previous hash";
    if (
      !Number.isSafeInteger(candidate.timestamp) ||
      candidate.timestamp < previous.timestamp ||
      candidate.timestamp > now + MAX_BLOCK_CLOCK_SKEW_MS
    ) {
      return "invalid timestamp";
    }
    if (!candidate.data || !Array.isArray(candidate.data.transactions)) {
      return "block has no transaction list";
    }

    // Recompute merkle root and hash from the content; never trust supplied values
    const block = Block.fromJSON(candidate);
    if (candidate.merkleRoot !== undefined && candidate.merkleRoot !== block.merkleRoot) {
      return "merkle root does not match transactions";
    }
    if (block.calculateHash() !== candidate.hash) return "hash does not match contents";

    const target = "0".repeat(this.difficulty);
    if (!candidate.hash.startsWith(target)) return "insufficient proof of work";

    const validatorKey = this.validators.get(candidate.validator);
    if (!validatorKey) return `unknown validator "${candidate.validator}"`;
    if (!candidate.signature || !block.verifySignature(validatorKey)) {
      return "invalid validator signature";
    }

    const blockNullifiers = new Set();
    for (const tx of candidate.data.transactions) {
      // Votes are the only transaction type on this ledger
      const problem = Blockchain.checkVoteTx(tx);
      if (problem) return `invalid vote transaction: ${problem}`;
      if (seenNullifiers.has(tx.nullifier) || blockNullifiers.has(tx.nullifier)) {
        return "duplicate vote nullifier";
      }
      blockNullifiers.add(tx.nullifier);
    }

    for (const n of blockNullifiers) seenNullifiers.add(n);
    return null;
  }

  // Validate a whole chain from our genesis. Returns error string or null.
  validateChain(chain) {
    if (!Array.isArray(chain) || chain.length === 0) return "empty chain";
    if (!chain[0] || chain[0].hash !== Block.genesis().hash) return "genesis block mismatch";
    const seen = new Set();
    for (let i = 1; i < chain.length; i++) {
      const problem = this.validateBlock(chain[i], chain[i - 1], seen);
      if (problem) return `block ${i}: ${problem}`;
    }
    return null;
  }

  isChainValid() {
    return this.validateChain(this.chain) === null;
  }

  // Append a block produced locally or received from a peer.
  // Returns true when accepted.
  async addBlock(newBlock) {
    await this.ready;
    // Every peer passes a new block on, so the same one arrives several times
    if (newBlock && newBlock.hash && this.chain[newBlock.index]?.hash === newBlock.hash) {
      return false;
    }
    // validateBlock adds the block's nullifiers to the set only when valid
    const problem = this.validateBlock(
      newBlock,
      this.getLatestBlock(),
      this.chainNullifiers,
    );
    if (problem) {
      console.log(`Rejected block ${newBlock && newBlock.index}: ${problem}`);
      return false;
    }

    const block = Block.fromJSON(newBlock);
    this.chain.push(block);
    try {
      await this.saveBlocks(this.chain.length - 1);
    } catch (error) {
      // Never keep a block that is not on disk
      this.chain.pop();
      this.rebuildVoteIndex();
      throw error;
    }
    this.indexBlock(block);
    this.prunePending();
    await this.savePending();
    return true;
  }

  // Replace our chain with a longer one from a peer, only if it is fully
  // valid AND keeps every vote we already hold (a fork must never drop votes).
  // Returns { accepted, reason }.
  async replaceChain(receivedChain) {
    await this.ready;
    if (!Array.isArray(receivedChain) || receivedChain.length <= this.chain.length) {
      return { accepted: false, reason: "not longer than local chain" };
    }
    const problem = this.validateChain(receivedChain);
    if (problem) return { accepted: false, reason: problem };

    const incoming = new Set();
    for (const block of receivedChain) {
      for (const tx of block.data.transactions || []) {
        if (tx.type === "VOTE") incoming.add(tx.transactionHash);
      }
    }
    for (const block of this.chain) {
      for (const tx of (block.data && block.data.transactions) || []) {
        if (tx.type === "VOTE" && !incoming.has(tx.transactionHash)) {
          return { accepted: false, reason: "replacement would drop recorded votes" };
        }
      }
    }

    // Only blocks from the first difference onwards need rewriting
    let firstChanged = 0;
    while (
      firstChanged < this.chain.length &&
      this.chain[firstChanged].hash === receivedChain[firstChanged].hash
    ) {
      firstChanged++;
    }

    this.chain = receivedChain.map((d) => Block.fromJSON(d));
    this.rebuildVoteIndex();
    await this.saveBlocks(firstChanged);
    await this.savePending();
    return { accepted: true };
  }

  // Create a new block with pending transactions
  async createBlock(validatorId) {
    await this.ready;
    const previousBlock = this.getLatestBlock();
    const pendingSnapshot = [...this.pendingTransactions];
    const newBlock = new Block(
      previousBlock.index + 1,
      Math.max(Date.now(), previousBlock.timestamp),
      {
        transactions: pendingSnapshot,
      },
      previousBlock.hash,
    );

    await newBlock.mineBlock(this.difficulty);

    newBlock.validator = validatorId;

    return { block: newBlock, pendingSnapshot };
  }

  // Commit block and clear pending transactions
  async commitBlock(newBlock, pendingSnapshot) {
    await this.ready;
    this.pendingTransactions = this.pendingTransactions.filter(
      (tx) => !pendingSnapshot.includes(tx),
    );
    await this.savePending();
  }

  // Structural + cryptographic checks for one ledger vote transaction.
  // Returns an error string, or null when the transaction is valid.
  static checkVoteTx(tx) {
    if (!tx || tx.type !== "VOTE") return "not a vote transaction";
    if (
      typeof tx.electionId !== "string" ||
      typeof tx.encryptedBallot !== "string" ||
      typeof tx.nullifier !== "string" ||
      !/^[0-9a-f]{64}$/.test(tx.nullifier) ||
      !Number.isSafeInteger(tx.timestamp)
    ) {
      return "vote must include electionId, encryptedBallot, nullifier (64 hex) and timestamp";
    }
    if (tx.transactionHash !== computeTransactionHash(tx)) {
      return "transaction hash does not match vote contents";
    }
    if (!verifyAuthoritySignature(tx)) {
      return "missing or invalid vote-authority signature";
    }
    return null;
  }

  // For voting system - add a vote transaction.
  // Votes carry no voter identity: authorisation comes from the backend's
  // vote-authority signature, uniqueness from the nullifier.
  addVoteTransaction(vote) {
    const tx = {
      type: "VOTE",
      electionId: String(vote.electionId),
      encryptedBallot: vote.encryptedBallot,
      nullifier: vote.nullifier,
      timestamp: vote.timestamp,
      authoritySignature: vote.authoritySignature,
    };
    tx.transactionHash = computeTransactionHash(tx);

    const problem = Blockchain.checkVoteTx(tx);
    if (problem) {
      throw new Error(`Cannot add invalid vote to chain: ${problem}`);
    }

    if (this.usedNullifiers.has(tx.nullifier)) {
      throw new Error("Vote nullifier has already been used");
    }

    this.usedNullifiers.add(tx.nullifier);
    this.pendingTransactions.push(tx);

    return { blockIndex: this.getLatestBlock().index + 1, transaction: tx };
  }

  isNullifierUsed(nullifier) {
    return this.usedNullifiers.has(nullifier);
  }

  // NODE_PRIVATE_KEY (64 hex, optional): the block-signing key to use when the
  // database holds none, so a node that lost its data folder can keep
  // validating its own old blocks. Returns lowercase hex or null; throws when set but invalid.
  static nodePrivateKeyFromEnv() {
    const raw = (process.env.NODE_PRIVATE_KEY || "").trim();
    if (!raw) return null;
    try {
      if (!/^[0-9a-f]{64}$/i.test(raw)) throw new Error("not 64 hex characters");
      Block.publicKeyFor(raw);
    } catch (err) {
      throw new Error(`NODE_PRIVATE_KEY is invalid (${err.message}); expected a P-256 private key as 64 hex characters`);
    }
    return raw.toLowerCase();
  }

  // This node's block-signing keypair. A key stored in the database always
  // wins: it signed the blocks already on the chain.
  async getOrCreateNodeKey() {
    await this.ready;
    const envKey = Blockchain.nodePrivateKeyFromEnv();
    try {
      const saved = JSON.parse(await this.db.get("nodeKeyPair"));
      if (envKey && Block.publicKeyFor(envKey) !== String(saved.publicKey).toLowerCase()) {
        console.warn(
          "WARNING: NODE_PRIVATE_KEY differs from the key stored in this node's database; using the stored key",
        );
      }
      return saved;
    } catch (err) {
      if (!err.notFound) throw err;
    }
    const keyPair = envKey
      ? { privateKey: envKey, publicKey: Block.publicKeyFor(envKey) }
      : Block.generateKeyPair();
    await this.db.put("nodeKeyPair", JSON.stringify(keyPair), SYNC);
    console.log(
      envKey
        ? "Stored node keypair from NODE_PRIVATE_KEY"
        : "Generated and persisted new node keypair",
    );
    return keyPair;
  }

  // Register a validator's block-signing key.
  // - Pinned mode (TRUSTED_VALIDATORS set): only the pinned key is accepted.
  // - Otherwise trust on first use: a known validator's key never changes.
  // Returns true when the key is (now) trusted for this validator.
  registerValidator(validatorId, publicKey) {
    if (typeof validatorId !== "string" || !/^04[0-9a-f]{128}$/i.test(publicKey || "")) {
      return false;
    }
    const key = publicKey.toLowerCase();
    if (this.pinnedValidators && validatorId !== this.nodeId) {
      if (this.pinnedValidators.get(validatorId) !== key) return false;
    }
    const existing = this.validators.get(validatorId);
    if (existing && existing !== key) return false;
    this.validators.set(validatorId, key);
    return true;
  }

  // Get all votes for a specific election
  getElectionVotes(electionId) {
    return this.electionVoteIndex.get(electionId) || [];
  }
}

module.exports = Blockchain;
