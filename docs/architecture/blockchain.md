# Blockchain Mechanics

## Consensus

Blocks use a light **Proof of Work** (difficulty 2, leading zeros) plus a **validator signature**. Every node starts from the same fixed genesis block (`Block.genesis()`); a node holding a ledger with a different genesis or the old hash format refuses to start until its data is reset.

Every block received from a peer — singly (`BLOCK_BROADCAST`) or as a whole chain (`CHAIN`) — is fully validated (`Blockchain.validateBlock` / `validateChain`):

- index and `previousHash` linkage, non-decreasing timestamp, not more than 2 minutes in the future
- Merkle root and block hash recomputed from the contents (supplied values are never trusted)
- proof-of-work target
- signature by a **known validator** (see *Validator keys* in the [API doc](../api/blockchain-node.md#node-identity))
- every vote transaction: hash, vote-authority signature, and a nullifier not already on the chain

A longer chain replaces the local one only if it is valid **and still contains every vote the node already holds**, so a fork can never drop recorded votes.

This is not Byzantine fault tolerant consensus. A node holding the shared API key can still join, and without `TRUSTED_VALIDATORS` it can register a new validator identity and extend the chain with empty blocks. It cannot add, alter, replay or drop votes. Use `TRUSTED_VALIDATORS` in production.

## Peer Network

4 blockchain nodes run for peer consensus (default). Each node runs Express on ports 3001-3004 with:

- HTTP API (`index.js`)
- Socket.IO for P2P messaging
- LevelDB persistence (`levelup` + `leveldown` at `./data/{nodeId}`)

Peer discovery uses `PEERS` env var — comma-separated URLs of sibling nodes. Connections stagger by 2s to avoid thundering herd.

`PeerManager` (in `src/network/peerManager.js`) handles heartbeat monitoring, health tracking, and message broadcasting.

## Transaction Structure

Vote transactions submitted to `POST /vote`:

```json
{
  "voterId": "STU001",
  "electionId": "election-123",
  "encryptedBallot": "<RSA-OAEP base64>",
  "nullifier": "<SHA-256 hex>",
  "timestamp": 1763026068827,
  "signature": "<ECDSA base64>",
  "transactionHash": "<SHA-256 hex>"
}
```

`transactionHash` is **deterministic** — computed server-side as SHA-256 of `{electionId, nullifier, encryptedBallot, timestamp}`. This allows independent verification: anyone with the transaction data can recompute the hash and confirm it matches the chain record.

Each vote is stored as a pending transaction. When a block is mined, pending transactions are snapshotted and committed into the block body.

## Double-Vote Prevention

Nullifiers enforce single-vote-per-election. `Blockchain.isNullifierUsed()` in `src/core/blockchain.js:174` scans all blocks and pending transactions. A matching nullifier rejects the vote.

**Server-derived nullifiers:** Nullifiers are `HMAC-SHA256(NULLIFIER_SECRET, electionId, userId)`, issued by the backend; client-chosen values are rejected. The node rebuilds its used-nullifier set from the chain on load, block add and chain replacement, so a restart does not forget which nullifiers voted.

**Vote-authority signatures:** Vote transactions carry no voter identity. Each is signed by the backend's `VOTE_AUTHORITY_PRIVATE_KEY`; nodes verify it with `VOTE_AUTHORITY_PUBLIC_KEY` and reject unsigned or mis-signed votes. See [vote-integrity.md](./vote-integrity.md).

**TOCTOU protection (H-06):** A UNIQUE constraint on `votes_meta.nullifier_hash` plus transaction isolation with `ER_DUP_ENTRY` handling prevents race conditions during concurrent vote submissions.

## Block Structure

`services/blockchain-node/src/core/block.js`:

```javascript
{
  index: 1,
  timestamp: 1763026068827,
  data: { transactions: [...] },
  previousHash: "abc123...",
  merkleRoot: "22b8b069...",        // Merkle tree of block data
  hash: "def456...",                // SHA-256 of all above + nonce
  nonce: 35293,                     // PoW counter
  validator: "node1",               // Block producer
  signature: "<ECDSA P-256 hex>"    // Validator signature
}
```

`merkleRoot` is calculated from block data via `MerkleTree` (`merkleTree.js`). The root is included in `calculateHash()` so tampering with any transaction changes the block hash.

Genesis block is created at index 0 with message "Genesis Block" and empty transactions.

## Mining Flow

1. `POST /mine`: create block from pending transactions
2. `mineBlock(difficulty)`: increment nonce until hash starts with `difficulty` zeros
3. `signBlock(privateKey)`: ECDSA P-256 signature using node's persistent keypair (from LevelDB)
4. `addBlock()`: validate index, previousHash, hash, validator, and verify block signature against registered validator key (H-18)
5. `await saveBlocks(tip)`: persist the new block to LevelDB before returning (C-04)
6. `commitBlock()`: remove mined transactions from pending, rebuild vote index
7. Broadcast to peers via Socket.IO `BLOCK_BROADCAST`

## Chain Synchronization

On receiving a longer chain (`CHAIN_RESPONSE` message), the node validates:

- Sequential indices (0, 1, 2, ...)
- `previousHash` links match between consecutive blocks
- Block hash integrity via `Block.calculateHash()`
- Block signatures against registered validator keys (canonical JSON serialization — H-03)

Uses longest-chain rule for conflict resolution.

**Order of messages:** a node handles chain, vote, block and join messages strictly one after another, so two blocks that arrive together are both added. A node that sees a gap asks the sender for its chain on the same link (one open request per peer, repeated after 15 s). Peer messages may be up to 100 MB, because a full chain passes 1 MB at about 900 one-vote blocks.

## Merkle Tree Integration

`services/blockchain-node/src/core/merkleTree.js` implements a binary Merkle tree using SHA-256:

- Leaves are vote data hashes
- Tree builds bottom-up — odd nodes duplicate the last sibling
- `getProof()` returns O(log n) sibling hashes
- `verifyProof()` walks siblings to recompute root

API endpoints serve Merkle roots per block/election, generate proofs per vote, and batch-verify multiple proofs. See [Merkle API](../api/blockchain-node.md) for endpoint details.

## Persistence

LevelDB stores the full chain at `./data/{nodeId}`, one key per block (`block:<12-digit index>`) plus `height`. `Blockchain.saveBlocks(fromIndex)` writes only the blocks from that index on, so adding a block writes one block. `loadChain()` reconstructs blocks with `Block` constructors on startup; a ledger written by an older version (whole chain under the key `chain`) is converted on first start. A read error stops the node instead of starting from genesis. No chain history is pruned — the full ledger persists.

**Pending pool:** votes waiting for a block are stored under the LevelDB key `pending` (`savePending()`), written before `POST /vote` answers and after every block. `loadPending()` restores them at start and re-checks each one. The backend records a voter as "voted" on that answer, so a pool kept only in memory would lose votes on a restart. The node handles `SIGTERM` (Docker stop) the same as `SIGINT`.

**Genesis block guard (C-03):** `init()` checks `this.chain.length` before creating genesis block — prevents duplicate genesis blocks on restart when chain is loaded from DB.

**Async persistence (C-04):** `addBlock()` awaits `saveBlocks()` to ensure blocks are persisted before returning; if the write fails the block is dropped from memory too. Chain is never lost on process exit. Blocks, the pending pool and the node key are written with `sync: true`, so a confirmed vote also survives a power cut.

**Election vote index (M-12):** `rebuildVoteIndex()` builds an in-memory `electionId → [votes]` map on startup, avoiding O(n) chain scans per query.

## Validator Keypairs

Each node generates an ECDSA P-256 keypair on first boot and **persists it to LevelDB** (key: `node_key`) via `Blockchain.getOrCreateNodeKey()`. On subsequent restarts, the same key is loaded. This ensures:

- **Stable validator identity** — node ID remains consistent across restarts (C-02)
- **Block signature continuity** — blocks signed by a node can always be attributed to the same validator
- **Peer authentication** — nodes identify each other via persistent public keys (H-29)

If the LevelDB volume is destroyed, the node uses `NODE_PRIVATE_KEY` when it is set and gets its ledger back from the other nodes. Without it, the node creates a new identity and rejects the blocks it signed before. A stored key always wins over `NODE_PRIVATE_KEY`. Keypairs are never regenerated during normal operation.

## Network Recovery & Byzantine Tolerance

Nodes do not score or quarantine each other. A block or vote from a peer that fails validation is refused, and the node keeps listening. What protects the network:

- Every peer link needs the shared `BLOCKCHAIN_API_KEY` in the Socket.IO handshake.
- Each block is signed by its validator, and the key is pinned (`TRUSTED_VALIDATORS`) or learned on first use and never replaced.
- Every block and vote is fully validated (hashes, proof of work, signatures, unique nullifiers). Chain sync uses the longest-valid-chain rule described under [Consensus](#consensus), and a node that receives a block ahead of its tip requests the sender's chain.

Full BFT consensus (PBFT) is a production target and is not implemented.

## Further Reading

- [Blockchain API](../api/blockchain-node.md) — all REST endpoints
- [Security Architecture](../security/threat-model.md) — attack surfaces, BFT, peer validation
- **New to blockchain?** See the [Knowledge Base](../knowledge/blockchain.md) for academic explanation of how blockchain works
