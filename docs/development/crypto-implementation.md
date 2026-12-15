# Cryptography Implementation

Two layers: client-side (Web Crypto API) for key operations, server-side (Node native `crypto`) for verification.

## Client-Side — `services/frontend/src/services/crypto.js`

Uses browser Web Crypto API (`window.crypto.subtle`).

### Key Generation

| Algorithm | Curve/Length | Usage            | Purpose             |
| --------- | ------------ | ---------------- | ------------------- |
| ECDSA     | P-256        | `sign`, `verify` | Vote authentication |

The voter's keypair is generated during user registration via `generateUserKeypairs()`. The browser does not generate an RSA keypair. The RSA-OAEP 2048-bit keypair belongs to the election: the browser only encrypts the ballot with the election's public key.

### Digital Signatures

- `signData(data, privateKey)` — SHA-256 hash + ECDSA P-256 signature, output as base64

### Ballot Encryption

- `encryptBallot(ballotData, electionPublicKey)` — RSA-OAEP 2048-bit encryption of JSON-serialized ballot
- Output: base64-encoded ciphertext

### Nullifier

Server-derived HMAC: `HMAC-SHA256(NULLIFIER_SECRET, "vote-nullifier:v1:" + electionId + ":" + userId)`, fetched by the client from `GET /api/elections/:id/nullifier`. Deterministic per voter+election pair; the backend rejects any other value. See `docs/architecture/vote-integrity.md`.

### Key Storage

Stored in **IndexedDB** under store `voting_keys_{userId}`, encrypted with AES-256-GCM using a random salt (per encryption) + PBKDF2-derived key (100k iterations) from user password. localStorage no longer used for key storage (security improvement).

### Key Manager — `services/frontend/src/services/keyManager.js`

Lifecycle wrapper around `crypto.js`:

- `initializeUserKeys(userId, password)` — generate + store in IndexedDB
- `loadUserKeys(userId, password)` — retrieve from IndexedDB into memory
- `adoptKeys(keypairs, userId, password)` — store fresh keys in IndexedDB after the server accepted the new signing key (new device)
- `getCurrentKeys()` / `clearKeys()` — read or wipe the in-memory keys (clear on logout)
- `hasStoredKeys(userId)` — check if IndexedDB has keys for the user
- `generateVote(voteData, electionId, electionPublicKey, serverNullifier)` — creates signed, encrypted vote package

## Server-Side — `services/backend/utils/signing.js`

Uses Node native `crypto` module (no `elliptic` dependency).

### ECDSA Verification

`verifyECDSASignature(publicKeyBase64, signatureBase64, data)` — full cryptographic verification:

1. Parses SPKI-encoded public key (DER), extracts P-256 x/y coordinates
2. SHA-256 hashes the data (using canonical JSON: keys sorted)
3. Decodes IEEE P1363-format signature (r || s, 64 bytes for P-256)
4. Verifies ECDSA via native `crypto.createVerify()` with SPKI format

### Backend Token/Hash Utilities

- `generateToken()` — `crypto.randomBytes(32).toString('hex')`
- `hashPassword()` / `comparePassword()` — native `bcrypt` (12 salt rounds, off the main thread)
- `verifyECDSASignature()` — uses native crypto, canonical JSON

## Transaction Hash

Backend computes deterministic transaction hash: `SHA-256({ electionId, nullifier, encryptedBallot, timestamp })` and returns it as the vote receipt.

Blockchain node computes deterministic hashes:

- **Block hash**: SHA-256 of `index + timestamp + JSON.stringify(data) + previousHash + nonce + merkleRoot`
- **Vote hash**: SHA-256 of `electionId + nullifier + encryptedBallot + timestamp`

## Key Flow

```text
Registration
  → generateSigningKeypair()  (ECDSA P-256)
  → export public key → send to backend as publicKey
  → store private key in IndexedDB

Voting
  → GET /api/elections/:id/nullifier  (server-derived HMAC)
  → encryptBallot(ballot, electionPublicKey)  (RSA-OAEP)
  → signData(votePackage, privateKey)  (ECDSA P-256)
  → submit { encryptedBallot, nullifier, electionId, timestamp, signature, publicKey }
```

Backend verifies signature via `verifyECDSASignature()` using native `crypto`, checks nullifier uniqueness (UNIQUE constraint), and records vote.
