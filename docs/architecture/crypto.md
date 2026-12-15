# Cryptographic Primitives

## Key Types

| Purpose                          | Algorithm   | Key Size | Usages           |
| -------------------------------- | ----------- | -------- | ---------------- |
| Digital signatures               | ECDSA P-256 | 256-bit  | sign, verify     |
| Ballot encryption (election key) | RSA-OAEP    | 2048-bit | encrypt, decrypt |

The voter's ECDSA keypair is generated client-side in the browser via **Web Crypto API** (`window.crypto.subtle`). The browser does not generate an RSA keypair. RSA-OAEP is used only with the election's public key to encrypt the ballot.

ECDSA uses P-256 (secp256r1) curve. RSA-OAEP uses SHA-256 as hash function with exponent `0x10001`.

## Flow

### Registration

`KeyManager.initializeUserKeys()` in `services/frontend/src/services/keyManager.js:25`:

1. Generate ECDSA P-256 signing keypair (via `CryptoService.generateSigningKeypair()`)
2. Export the public key as SPKI base64 → send to backend as `publicKey`
3. Export the private key as PKCS8 base64 → encrypt with AES-256-GCM using random salt and store in **IndexedDB** (key: `voting_keys_{userId}`)

### Voting

`CryptoService.createVotePackage()` in `services/frontend/src/services/crypto.js`:

1. Fetch the voter's nullifier and the server time from `GET /api/elections/:id/nullifier` (server-derived HMAC, see [vote-integrity.md](./vote-integrity.md))
2. Create ballot `{candidateId, timestamp, electionId}`, with the server time as `timestamp` (the device clock is never used)
3. Encrypt ballot with election's RSA public key via RSA-OAEP
4. Build vote package `{encryptedBallot, nullifier, electionId, timestamp}`
5. Sign package with ECDSA private key
6. Submit to backend `{votePackage, signature, publicKey}`. The backend requires `publicKey` to be the account's registered key, re-signs the ledger transaction with the vote-authority key, and stores no voter signature or public key with the ballot

### Backend Verification

`services/backend/utils/signing.js` — `verifyECDSASignature()`:

1. **Canonical JSON serialization** — Sort object keys before signing/verifying to prevent key-order mismatches (H-03)
2. Parse SPKI public key via native `crypto.createPublicKey()`
3. Verify signature using `crypto.verify()` with SPKI format and SHA-256 digest

**Canonical JSON** (`signing.js`): sorts the object keys alphabetically before stringification. Ensures identical serialization across client and server.

## Blockchain Node Keys

**Persistent ECDSA keypairs** (`blockchain-node/src/core/blockchain.js:getOrCreateNodeKey`):

Each blockchain node generates an ECDSA P-256 keypair on first boot and **persists it to LevelDB** (key: `node_key`). On subsequent restarts, the same key is loaded. This ensures:

- **Stable validator identity** — node ID remains consistent across restarts (C-02)
- **Block signature continuity** — blocks signed by a node can always be attributed to the same validator
- **Peer authentication** — nodes identify each other via their persistent public keys (H-29)

Keypairs are never regenerated. If the LevelDB volume is destroyed, the node takes its key from `NODE_PRIVATE_KEY` when that is set (node 1: `BLOCKCHAIN_NODE1_PRIVATE_KEY` in `.env`); otherwise it creates a new identity and then rejects its own old blocks. Signing uses Node's built-in `crypto`.

## Nullifiers

Nullifiers prevent double-voting without revealing voter identity.

**Generation** (`services/backend/utils/nullifier.js`):

Server-side derivation, returned to the voter by `GET /api/elections/:id/nullifier`:

```javascript
HMAC-SHA256(NULLIFIER_SECRET, "vote-nullifier:v1:" + electionId + ":" + userId)
```

Deterministic per voter+election, so a voter cannot obtain a second nullifier. Without `NULLIFIER_SECRET` a nullifier cannot be linked to a user. The backend rejects any vote whose nullifier differs from the derived value. See [vote-integrity.md](./vote-integrity.md).

Server rejects duplicate nullifiers at both chain level (`Blockchain.isNullifierUsed()`) and vote submission via database unique constraint on `nullifier_hash`.

## Voter Anonymity: What Is Implemented

Blind signatures are **not implemented**. There is no blind-sign endpoint and no
code issues or checks blind tokens. Earlier versions of this document described
them as if they existed.

What separates a ballot from the voter today:

- A ledger vote transaction holds `{electionId, encryptedBallot, nullifier, timestamp}`
  and the vote-authority signature. It holds no user ID, voter public key or voter signature.
- The nullifier is an HMAC keyed with `NULLIFIER_SECRET`. Without that secret
  nobody can tell which voter a nullifier belongs to.
- The ballot is encrypted with the election key and is not decrypted before
  results are released.

What this does **not** give:

- The backend operator holds `NULLIFIER_SECRET` and the (wrapped) election
  private keys. Someone with both can recompute a voter's nullifier, find that
  vote on the ledger and decrypt it. Ballot secrecy therefore depends on
  trusting the operator. Removing that trust needs blind signatures or
  anonymous credentials plus threshold decryption — see
  [vote-integrity.md](./vote-integrity.md) → Residual risks.
- Votes are mined right after submission, so the time of a request and the time
  of a block can be matched.

## Client-Side Key Manager

`KeyManager` (`services/frontend/src/services/keyManager.js`) manages the full key lifecycle:

| Method                                                                   | Purpose                                                                                                                                                |
| ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `initializeUserKeys(userId, password)`                                   | Generate the ECDSA keypair, export the public key for the server, encrypt and store the private key in **IndexedDB**                                   |
| `loadUserKeys(userId, password)`                                         | Decrypt the stored keypair from IndexedDB and load it into memory                                                                                      |
| `adoptKeys(keypairs, userId, password)`                                  | Store freshly generated keys in IndexedDB and load them into memory, after the server accepted the new signing key (used when setting up a new device) |
| `getCurrentKeys()`                                                       | Return in-memory keys (null if not loaded)                                                                                                             |
| `clearKeys()`                                                            | Wipe keys from memory (on logout)                                                                                                                      |
| `hasStoredKeys(userId)`                                                  | Check if IndexedDB has keys for user                                                                                                                   |
| `generateVote(voteData, electionId, electionPublicKey, serverNullifier, serverTime)` | Create encrypted, signed vote package via `CryptoService`, using the nullifier and time issued by the server |

Keys are held in memory as `CryptoKey` objects for the session lifetime. `clearKeys()` must be called on logout to prevent stale key access.

## Key Storage

**Current:** IndexedDB with random salt per encryption + PBKDF2-derived key from password → AES-256-GCM encrypt private keys. See `crypto.js:373-427`. localStorage no longer used for key storage (security improvement).

**Production recommendation:** Hardware Security Module (HSM) or WebAuthn for key access.

## Transaction Hash

Server computes deterministic transaction hash on vote submission (see [blockchain.md](blockchain.md) → Transaction Structure):

```javascript
SHA - 256({ electionId, nullifier, encryptedBallot, timestamp });
```

Hash is returned as receipt. Voter can later prove their vote was included (via Merkle proof) without revealing ballot contents.

## Voting Receipt

`POST /vote` response includes:

```json
{
  "receipt": {
    "receiptId": "<opaque-short-id>",
    "transactionHash": "<SHA-256 hex>",
    "timestamp": 1763026068827,
    "blockIndex": 4
  }
}
```

The receipt holds the transaction hash and a short receipt ID, not the nullifier. Two limits to keep in mind:

- The voter's browser does know its nullifier: it fetches it from `GET /api/elections/:id/nullifier` and signs it into the vote package.
- The public explorer lists every vote transaction with its hash and nullifier. Anyone holding a receipt can look the transaction up and confirm that it is on the chain. That is the purpose of the receipt.

The receipt shows that its holder voted. It does not show how: the ballot on the chain is encrypted with the election key.

## Further Reading

- [Frontend Crypto](../development/crypto-implementation.md) — browser usage, key manager, test scripts
- [Threat Model](../security/threat-model.md) — attack surfaces, mitigations, trust boundaries
- [Security Operations](../security/operations.md) — monitoring, incident response
- [Audit Trail](../security/audit.md) — logging, integrity verification
- **New to cryptography?** See the [Knowledge Base](../knowledge/cryptography.md) for academic explanation of ECC, RSA, hashing, and digital signatures
