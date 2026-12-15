# Vote Integrity Design

How a vote is authorised, made unique, and recorded without putting the voter's identity on the ledger.

## Roles of each key

| Key | Held by | Purpose |
|---|---|---|
| Voter ECDSA P-256 key | Voter's browser (IndexedDB, password-encrypted); public half in `users.public_key` | Proves the vote package came from the registered device. Verified by the backend only. Never stored with the ballot. |
| `NULLIFIER_SECRET` | Backend | HMAC key that derives the per-voter, per-election nullifier. |
| `VOTE_AUTHORITY_PRIVATE_KEY` | Backend | Signs each ledger vote transaction after the backend has authorised the voter. |
| `VOTE_AUTHORITY_PUBLIC_KEY` | Every blockchain node | Nodes accept only vote transactions that verify against it. |
| Election RSA-OAEP key | Election (public half to voters) | Encrypts the ballot in the browser. |

## Flow

1. The voter app calls `GET /api/elections/:id/nullifier`. The backend returns
   `HMAC-SHA256(NULLIFIER_SECRET, "vote-nullifier:v1:<electionId>:<userId>")` and its own clock as `serverTime`.
   The value is deterministic per (voter, election) and cannot be linked to the user without the secret.
2. The browser encrypts `{candidateId, timestamp, electionId}` with the election key, builds
   `{encryptedBallot, nullifier, electionId, timestamp}` and signs it with the voter's ECDSA key.
   Both timestamps are the `serverTime` from step 1; the device clock is never used, so a voter whose clock is
   wrong can still vote.
3. `POST /api/elections/:id/vote`. The backend checks, in order:
   - the account role may vote (`admin` and `board_member` may not);
   - the timestamp is within 15 minutes in the past / 2 minutes in the future;
   - the election is `active` and between `start_date` and `end_date`;
   - `publicKey` equals the account's registered `users.public_key`;
   - `nullifier` equals the server-derived value;
   - the voter's signature verifies.
4. Inside one DB transaction the backend locks the voter's `voter_registrations` row (`SELECT … FOR UPDATE`),
   rejects if already `voted`, then builds the ledger transaction
   `{electionId, encryptedBallot, nullifier, timestamp}`, signs it with the vote-authority key and submits it to the node.
   Only after the node accepts does it insert `votes_meta`, mark the registration `voted` and commit.
5. The node verifies the authority signature and the transaction hash, rejects a nullifier it has already seen,
   and queues the transaction for the next block.
6. The backend answers the voter once the vote is committed and the participation audit entry is written, then
   mines in the background: one mining loop per process, and votes that arrive during a round get one more round.
   Pending votes are stored on disk by the node, and the tally mines before it counts, so an unmined vote is not lost.

## Guarantees

- **One vote per voter per election.** The nullifier is not client-chosen, so the `UNIQUE(votes_meta.nullifier_hash)`
  constraint and the node's nullifier set both apply, and the row lock serialises concurrent requests.
  The node rebuilds its nullifier set from the chain on every load, block add, and chain replacement.
- **Only authorised votes reach the ledger.** Holding a node API key is not enough to add a vote; the authority signature is required.
- **No voter identity on the ledger or in `votes_meta`.** Ledger vote transactions contain no user ID, voter public key or voter signature,
  and `votes_meta` no longer stores the voter signature or public key. `VOTE_CAST` audit entries record participation only
  (no transaction hash or nullifier fragments).

## Residual risks (not yet addressed)

- The backend operator holds `NULLIFIER_SECRET` and can recompute which nullifier belongs to which user.
  Removing that requires blind signatures or anonymous credentials.
- Votes are mined right after the reply, so timing still correlates a voter's request with a block.
  Batching or mixing would reduce this.
- The backend still holds the election private keys (encrypted at rest, see below). Threshold decryption would remove this single point of trust.

## Tally

- Results are counted from the **ledger**, not from `votes_meta` (`services/backend/services/tally.js`). The backend re-verifies each vote's authority signature, counts one ballot per nullifier, and accepts a ballot only if it decrypts, names this election and names one of its candidates. A tally is reused for 30 seconds; after that the node is asked again and ballots are decrypted again only if the ledger's vote count changed. Requests that arrive during a count share it.
- The ledger count is compared with `votes_meta`; any difference is returned as `integrity.consistent = false` and logged as `TALLY INTEGRITY WARNING`.
- Nothing is decrypted before results are released, and results can only be released after voting ends.
- Election private keys are stored in `elections.tally_key` encrypted with `TALLY_KEY_ENCRYPTION_KEY` (AES-256-GCM, prefix `enc:v1:`). A database dump or backup alone cannot decrypt ballots. Keys created earlier are plaintext; encrypt them with `node scripts/wrap-election-keys.js --apply` (dry run without `--apply`). Keep `TALLY_KEY_ENCRYPTION_KEY` out of the database and its backups.

## Operational notes

- Ledger transactions created before this change carry no authority signature. Start from fresh node data
  (`docker compose … down -v`) after upgrading.
- `infra/scripts/generate-secrets.sh` creates the vote-authority key pair (base64 DER) in `.env`.
- Seeded test voters use deterministic, public, test-only keys (`tests/helpers/test-voter-keys.js`).
