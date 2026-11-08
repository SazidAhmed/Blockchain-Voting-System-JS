# Security Hardening: What Changed and Why

| | |
| --- | --- |
| Branch | `fix/security-hardening` (based on `dev` at `71fe7db`) |
| Date | 2026-11-07 |
| Size | 13 commits, 87 files, +2503 / −915 lines |
| Status | Not merged. Verified locally without Docker (see [Verification](#verification)) |

This page explains every change on the branch: what it changes, why it was needed, and which files to read. Each section matches one commit, so you can review them one at a time with `git show <commit>`.

> **Breaking change.** Existing ledgers and `.env` files don't work with this branch. Follow [Upgrade steps](#upgrade-steps) before you deploy.

## Summary

| # | Commit | Area | Change |
| --- | --- | --- | --- |
| 1 | `e6f0c0a` | Secrets | Services refuse to start with placeholder secrets; the setup script generates real ones |
| 2 | `38d523e` | Registration | Institution IDs are validated before the backend calls the directory |
| 3 | `f011e77` | Voting | The server issues nullifiers, records votes under a lock, and signs every ledger vote |
| 4 | `9ed6b49` | Blockchain | Nodes fully validate peer blocks and chains before accepting them |
| 5 | `db866da` | Frontend | Browsers no longer receive the node or directory API keys |
| 6 | `97f92d3` | Results | Tallies come from the ledger; election private keys are encrypted at rest |
| 7 | `43ac0d3` | Elections | Candidate edits stay inside their own election; elections with votes can't be deleted |
| 8 | `8f53e6e` | Auth | OTP verification is tied to the client that completed it; rate-limit IPs can't be faked |
| 9 | `2ba5e8a` | Scripts | The seeder refuses production and no longer creates `admin123` |
| 10 | `e9ed779` | CI | PR titles are passed to workflow scripts as data, not code |
| 11 | `1c3354a` | Repo | `.gitignore` covers key files, backups and `.env` variants |
| 12 | `beae27d` | Docker | phpMyAdmin requires a login |
| 13 | `409c11c` | Docs | Upgrade steps for operators |

---

## 1. Refuse placeholder secrets (`e6f0c0a`)

**Why.** The values in `.env.example` are public, so anyone can read them. The backend rejected only one hard-coded JWT string, and only in production. `generate-secrets.sh` skipped any variable that already had a value, so `change-me` placeholders survived setup and went live.

**What changed.**

- The backend checks its secrets at startup in every `NODE_ENV`. A missing, too short, or placeholder value stops startup:
  - `JWT_SECRET` and `NULLIFIER_SECRET` need at least 32 characters, and the two must differ.
  - `BLOCKCHAIN_API_KEY` and `INSTITUTION_API_KEY` need at least 16 characters.
  - `TALLY_KEY_ENCRYPTION_KEY` must be 64 hex characters.
  - `VOTE_AUTHORITY_PRIVATE_KEY` must parse as a P-256 key.
- The blockchain node and institution-api also stop on a missing or placeholder API key.
- `generate-secrets.sh`:
  - treats `change-me` values as missing;
  - generates every secret, including the MySQL and Grafana passwords and the vote-authority key pair;
  - keeps the `DB_*` variables in sync with `MYSQL_*`;
  - sets the `.env` file to mode `600`.

**Files.** [config/env.js](../../../services/backend/config/env.js), [backend index.js](../../../services/backend/index.js), [blockchain-node index.js](../../../services/blockchain-node/index.js), [institution-api server.js](../../../services/institution-api/src/server.js), [generate-secrets.sh](../../../infra/scripts/generate-secrets.sh)

---

## 2. Validate institution IDs before calling the directory (`38d523e`)

**Why.** The public lookup endpoint inserted the raw route parameter into the institution-api URL and sent the server's API key with the request. Encoded path segments could therefore reach other directory routes with that key attached. The endpoint also returned the full directory record, unmasked email included, to anonymous callers.

**What changed.**

- Institution IDs are normalised and checked against `^[A-Z0-9_-]{3,50}$` on lookup, `send-otp`, `verify-otp` and `register`.
- Every directory URL is built with `encodeURIComponent`, and redirects are not followed.
- The backend accepts only a response shaped like the record that was asked for.
- The public lookup returns a masked email and only the fields the registration form shows.
- New rate limit on lookups: 20 per 15 minutes.
- The institution-api `/voter-picker` page is opt-in (`ENABLE_VOTER_PICKER=true`, never in production), and its HTML no longer contains the API key.

**Files.** [routes/users.js](../../../services/backend/routes/users.js), [utils/institutionId.js](../../../services/backend/utils/institutionId.js), [middleware/rateLimiter.js](../../../services/backend/middleware/rateLimiter.js), [institution-api app.js](../../../services/institution-api/src/app.js), [voter-picker.js](../../../services/institution-api/src/routes/voter-picker.js)

---

## 3. Server-issued nullifiers and authority-signed votes (`f011e77`)

This is the largest change. The new design is documented in [vote-integrity.md](../../architecture/vote-integrity.md).

**Why.** Double voting and voter-to-ballot linkage had the same root causes:

- The server accepted any nullifier and any signing key the client chose.
- The "already voted" check ran outside a lock, so parallel requests could all pass it.
- The vote was written to the chain before the database transaction, so the two could disagree.
- The ledger stored the user ID and the voter's long-term public key next to the ballot, and the audit log stored fragments of the nullifier and transaction hash.

**What changed in the backend.**

- The nullifier is `HMAC-SHA256(NULLIFIER_SECRET, "vote-nullifier:v1:<electionId>:<userId>")`. The voter gets it from `GET /api/elections/:id/nullifier`, and the server rejects any other value.
- A vote must be signed with the public key registered to the account.
- Admins and board members can't vote. The vote timestamp must be recent, and the election's start date is enforced.
- The vote is recorded in one transaction with the voter's registration row locked (`SELECT … FOR UPDATE`). The vote is sent to the node inside that transaction, and the transaction commits only after the node accepts it.
- The ledger transaction `{electionId, encryptedBallot, nullifier, timestamp}` is signed with `VOTE_AUTHORITY_PRIVATE_KEY`.
- `votes_meta` no longer stores the voter's signature or public key, and audit entries no longer include linking fields.
- Validation now requires every vote field.

**What changed in the blockchain node.**

- A node accepts a vote only if it carries a valid vote-authority signature and a matching transaction hash.
- No voter ID, public key or voter signature is stored. The results endpoint strips these fields from older data.
- The set of used nullifiers is rebuilt from the chain on load and whenever the chain changes.
- `VOTE_AUTHORITY_PUBLIC_KEY` is required at startup.

**What changed in the frontend.** The voter signs over the nullifier the server issued. The receipt no longer shows the nullifier or the signature.

**What changed in tests and config.**

- All compose files pass the authority keys.
- Seeded test voters get deterministic, test-only keys from [test-voter-keys.js](../../../tests/helpers/test-voter-keys.js).
- The test suites fetch the nullifier from the server.
- Security-suite check S2 now expects HTTP 403 for an admin vote.
- `TEACH0001` is seeded for the security suite.

**Files.** [routes/elections/voting.js](../../../services/backend/routes/elections/voting.js), [utils/nullifier.js](../../../services/backend/utils/nullifier.js), [utils/voteAuthority.js](../../../services/backend/utils/voteAuthority.js), [node core/voteAuthority.js](../../../services/blockchain-node/src/core/voteAuthority.js), [core/blockchain.js](../../../services/blockchain-node/src/core/blockchain.js), [routes/votes.js](../../../services/blockchain-node/src/routes/votes.js), [crypto.js](../../../services/frontend/src/services/crypto.js), [VoteView.vue](../../../services/frontend/src/views/VoteView.vue)

---

## 4. Validate peer blocks and chains (`9ed6b49`)

**Why.**

- A node replaced its chain with any longer chain from a peer, and checked only that indexes and hashes linked up.
- The validator-signature check was skipped when a block left out its signature.
- Proof of work and the transactions inside a block were never checked.
- Each node created its own genesis block from `Date.now()`, so no two nodes shared one.
- No node knew any other node's key, so blocks broadcast by other nodes were always rejected.

**What changed.**

- All nodes share one fixed genesis block (`GENESIS_TIMESTAMP = 1735689600000`). A node refuses to start on a ledger with a different genesis block or the old hash format.
- The block hash is computed over `JSON.stringify([index, timestamp, data, previousHash, nonce, merkleRoot])`. The old format added index and timestamp together as numbers, so different blocks could produce the same input.
- Every received block is checked for:
  - links to the previous block, and timestamps;
  - the recomputed Merkle root and hash;
  - proof of work;
  - a signature from a known validator;
  - a valid vote-authority signature on every vote;
  - nullifiers that are not used elsewhere on the chain.
- A replacement chain is accepted only if it is fully valid and keeps every vote already recorded.
- Nodes announce their block-signing key in the authenticated handshake. A node trusts a key the first time it sees it and never replaces it. Operators can pin keys with `TRUSTED_VALIDATORS` instead, and `GET /node` returns each node's key.
- A node starts serving and connecting to peers only after its key is loaded.
- A node that falls behind requests the sender's chain.
- Message logs show only the message type.

**Files.** [core/block.js](../../../services/blockchain-node/src/core/block.js), [core/blockchain.js](../../../services/blockchain-node/src/core/blockchain.js), [network/peerManager.js](../../../services/blockchain-node/src/network/peerManager.js), [blockchain-node index.js](../../../services/blockchain-node/index.js), [routes/chain.js](../../../services/blockchain-node/src/routes/chain.js)

---

## 5. Stop sending API keys to browsers (`db866da`)

**Why.** The explorers sent `VITE_BLOCKCHAIN_API_KEY`, and the admin directory tab sent `VITE_INSTITUTION_API_KEY`, from the browser. Both had to equal the server keys, so anyone could read the master node key and the directory write key from the public JavaScript bundles. The node key controls voting, mining, validator registration and peer sockets.

**What changed.**

- New public, read-only backend endpoints: `GET /api/blockchain/chain`, `/node-status` and `/network-status`. Responses are cached for 3 seconds, and vote voter ID, public key and signature fields are removed.
- New `/api/admin/institution/*` endpoints require an admin login, accept only listed and validated fields, write an admin audit entry, and forward to institution-api with the server key.
- The explorers and the directory tab call the backend API client.
- `VITE_BLOCKCHAIN_API_KEY` and `VITE_INSTITUTION_API_KEY` are removed from the compose files and `.env.example`.
- The admin audit middleware records `req.ip` instead of the raw `X-Forwarded-For` header, and supports non-numeric resource IDs.

**Files.** [routes/blockchain.js](../../../services/backend/routes/blockchain.js), [routes/adminInstitution.js](../../../services/backend/routes/adminInstitution.js), [auditMiddleware.js](../../../services/backend/middleware/auditMiddleware.js), [BlockchainExplorer.vue](../../../services/frontend/src/views/BlockchainExplorer.vue), [AdminBlockchainExplorer.vue](../../../services/admin-panel/src/components/AdminBlockchainExplorer.vue), [AdminInstituteMembersTab.vue](../../../services/admin-panel/src/components/AdminInstituteMembersTab.vue)

---

## 6. Ledger tally and encrypted election keys (`97f92d3`)

**Why.**

- Results were decrypted from `votes_meta`, and the ledger was never consulted. Anyone who could write to the database could change the outcome.
- The RSA private key that decrypts every ballot was stored in plaintext in the same database, and therefore in its backups.
- The public `GET /api/elections/:id` decrypted every ballot on every request, even before results were released.
- Admins could release results while voting was still open.

**What changed.**

- The new tally service counts ballots from the node's copy of the ledger. It:
  - re-checks every vote-authority signature;
  - counts one ballot per nullifier;
  - accepts only ballots for this election and one of its candidates.

  It then compares the count with `votes_meta`, logs any mismatch, and returns an `integrity` summary. Results are cached per ledger height.
- Nothing is decrypted before release. After release, `GET /api/elections/:id` and `/admin/all` use the ledger tally.
- `POST /:id/release` works only after voting has ended.
- `elections.tally_key` is stored as `enc:v1:` + AES-256-GCM under `TALLY_KEY_ENCRYPTION_KEY`. Plaintext keys from before this change can still be read, and `scripts/wrap-election-keys.js` encrypts them. It's a dry run unless you pass `--apply`.

**Files.** [services/tally.js](../../../services/backend/services/tally.js), [utils/electionKeys.js](../../../services/backend/utils/electionKeys.js), [scripts/wrap-election-keys.js](../../../services/backend/scripts/wrap-election-keys.js), [routes/elections/crud.js](../../../services/backend/routes/elections/crud.js), [routes/elections/results.js](../../../services/backend/routes/elections/results.js)

---

## 7. Scope candidate updates and protect recorded votes (`43ac0d3`)

**Why.**

- `PUT /api/elections/:id` saved candidates with `INSERT … ON DUPLICATE KEY UPDATE` and used candidate IDs sent by the client. An admin editing any pending election could therefore rename candidates in an active or locked election.
- `PUT` also ignored `is_locked` and skipped the validation and escaping that create uses.
- Completed elections could be deleted, together with their recorded votes.

**What changed.**

- `PUT` validates and escapes input the same way create does.
- `PUT` applies only to elections that are pending, unlocked and not yet started, and a new start date must be in the future.
- Candidate IDs must belong to the election. This is checked with the rows locked, and every update is scoped by `election_id`.
- Updates are audit-logged.
- `DELETE` is refused when the election has recorded votes.
- The election, results and candidate routes record `req.ip` in audit entries, not the raw `X-Forwarded-For` header.

**Files.** [routes/elections/crud.js](../../../services/backend/routes/elections/crud.js), [middleware/validation.js](../../../services/backend/middleware/validation.js), [routes/elections/candidates.js](../../../services/backend/routes/elections/candidates.js), [routes/elections/results.js](../../../services/backend/routes/elections/results.js)

---

## 8. OTP binding, proxy trust and rate limits (`8f53e6e`)

**Why.** Gaps in registration, OTP handling and rate limiting let a third party take over a student's registration or lock other users out.

**What changed.**

- **OTP tied to the client.** Before, verification was recorded only against the institution ID, so whoever called `/register` for that ID next got the account. Now `/verify-otp` issues a single-use token, stored hashed and valid for 15 minutes. `/register` must present it and consumes it atomically. Requesting a new code doesn't reset a fresh verification.
- **OTP attempt limit.** Attempts were read and then incremented, so parallel guesses could get past the 3-attempt limit. Each attempt is now counted with one conditional `UPDATE`.
- **Proxy trust.** `trust proxy` was hard-coded to `1` while the backend port could be reached directly, so any client could set its own rate-limit IP with `X-Forwarded-For`. Proxy trust is now set by `TRUST_PROXY`, which is off by default and set to `1` in production, and nginx overwrites the header with `$remote_addr`.
- **Rate limits.**
  - The vote limit is per account, so voters behind one campus NAT no longer share 10 votes an hour.
  - The general limit can be tuned with `RATE_LIMIT_GENERAL_MAX`.
  - The node `/vote` limit was 10 per minute for the whole election, because all votes come from the backend. It is now configurable, with a default of 1200 per minute.
- **Email.**
  - OTPs never go to the Ethereal test mailbox in production, and a missing mail transport is an error in production.
  - Codes are logged only with `DEV_OTP_DEBUG=true` outside production.
  - Directory names are HTML-escaped in emails.
- **Logout.** Both apps now call `POST /api/users/logout`, which blacklists the JWT and clears the httpOnly cookie, before clearing local state.
- **Schema.** `otp_codes.verification_token_hash` is added and `institution_id` is widened to `VARCHAR(50)`. Fresh volumes get this from `001_initial_schema.sql`, and existing databases from migration `002` via `npm run migrate`. The docs now state correctly that the backend does not migrate on boot.

**Files.** [services/otpService.js](../../../services/backend/services/otpService.js), [routes/users.js](../../../services/backend/routes/users.js), [services/emailService.js](../../../services/backend/services/emailService.js), [middleware/rateLimiter.js](../../../services/backend/middleware/rateLimiter.js), [node rateLimiter.js](../../../services/blockchain-node/middleware/rateLimiter.js), [nginx.conf](../../../infra/docker/nginx/nginx.conf), [002_otp_registration_token.js](../../../services/backend/migrations/002_otp_registration_token.js), [RegisterView.vue](../../../services/frontend/src/views/RegisterView.vue), [frontend store](../../../services/frontend/src/store/index.js), [admin auth store](../../../services/admin-panel/src/store/auth.js)

---

## 9. Safe seeder (`2ba5e8a`)

**Why.** `docker-bootstrap.sh`, which the docs describe as "seed admin data", runs `seed.js`. That script always deleted users, votes, receipts and audit logs, then created `ADMIN001` with password `admin123`. Nothing stopped it from running in production, and `scripts/` ships in the production image.

**What changed.**

- The seeder refuses to run when `NODE_ENV=production`.
- It refuses when votes are recorded, unless you pass `--force`.
- The admin password comes from `SEED_ADMIN_PASSWORD`. If that's unset, the seeder generates a random password and prints it once. The password is hashed with bcrypt cost 12.
- The isolated test stack sets `SEED_ADMIN_PASSWORD`.
- The bootstrap prompt warns that data will be deleted.

**Files.** [scripts/seed.js](../../../services/backend/scripts/seed.js), [docker-bootstrap.sh](../../../infra/scripts/docker-bootstrap.sh), [docker-compose.test.yml](../../../infra/docker/docker-compose.test.yml)

---

## 10. CI workflow input handling (`e9ed779`)

**Why.** `pr-automation.yml` inserted `${{ github.event.pull_request.title }}` directly into a bash `run` block. A PR title containing shell syntax ran as code on the runner, which had `pull-requests: write` for same-repo PRs.

**What changed.** The title is passed in through `env:`. The GitHub Script step reads the author and base branch from `context.payload`.

**Files.** [pr-automation.yml](../../../.github/workflows/pr-automation.yml)

---

## 11. Ignore key material and backups (`1c3354a`)

**Why.** `.gitignore` didn't cover:

- `backups/`, which `docker-backup.sh` writes to;
- `infra/docker/nginx/ssl/`, the documented TLS key path;
- `*.pem` and `*.key` files;
- env files such as `.env.prod`.

A `git add -A` could commit any of them.

**What changed.** These paths are ignored. `.env.example` files stay tracked.

**Files.** [.gitignore](../../../.gitignore)

---

## 12. phpMyAdmin login (`beae27d`)

**Why.** phpMyAdmin logged in automatically (`PMA_USER` / `PMA_PASSWORD`) and also received the MySQL root password. Anyone who could reach port 8080 had full database access, including `elections.tally_key`. That includes other local users, anyone on an SSH tunnel, and a malicious web page using DNS rebinding through the operator's browser.

**What changed.** The automatic login credentials are removed, so phpMyAdmin shows its login screen.

**Files.** [docker-compose.yml](../../../infra/docker/docker-compose.yml), [docker-compose.test.yml](../../../infra/docker/docker-compose.test.yml)

---

## 13. Upgrade documentation (`409c11c`)

Upgrade steps were added to [deployment/setup.md](../../deployment/setup.md), and the phpMyAdmin login note to [database/setup.md](../../database/setup.md).

---

## Upgrade steps

The full checklist is in [deployment/setup.md](../../deployment/setup.md#upgrading-an-existing-installation-security-hardening). In short:

1. **Regenerate secrets:** `bash infra/scripts/generate-secrets.sh .env`. Remove `VITE_BLOCKCHAIN_API_KEY` and `VITE_INSTITUTION_API_KEY` from `.env`.
2. **Reset ledger data:** `docker compose -f infra/docker/docker-compose.yml down -v`. The genesis block and hash format changed, and votes created before this branch have no authority signature. **This also deletes MySQL data.**
3. **To keep an existing database instead**, run these in `services/backend`:
   - `npm run migrate`
   - `node scripts/wrap-election-keys.js --apply`
4. **Seed an admin** with `bash infra/scripts/docker-bootstrap.sh`, and save the password it prints, or set `SEED_ADMIN_PASSWORD` first.
5. **In production**, keep `TRUST_PROXY=1` only behind the provided nginx, and pin node keys with `TRUSTED_VALIDATORS`.

## Verification

Docker wasn't available, so **the full stack and `bash tests/run-tests.sh` have not been run yet**. Instead, each fix was tested in scratch copies using real blockchain nodes, the real route code, and an in-memory stand-in for MySQL. All 73 checks passed:

| Test set | Result | What it covered |
| --- | --- | --- |
| Vote path | 14/14 | Client-chosen nullifier, another account's key, admin vote, forged authority signature, and replay after restart are all rejected |
| Concurrency | 9/9 | 6 simultaneous votes from one voter record exactly 1, in both the database and the ledger |
| Peer network | 11/11 | 3 honest nodes and a rogue peer holding the API key: honest blocks replicate; key takeover and forged, unsigned or vote-dropping chains are rejected; pinned mode refuses unlisted validators; old ledgers refuse to start |
| Backend proxies | 11/11 | Identity fields removed, 401/403 enforced, fields filtered against the allowed list, requests forwarded with the server key |
| Tally | 9/9 | Correct counts; ballots for other elections and unknown candidates rejected; an inflated `votes_meta` doesn't change the result and is flagged; nothing decrypted before release |
| Election updates | 9/9 | Foreign candidate ID rejected with nothing written, locked and active elections refused, HTML escaped, past start date refused, an election with votes can't be deleted |
| OTP | 10/10 | 20 parallel wrong guesses count at most 3 attempts; the token works once and only for its holder; a parallel consume succeeds once |

Other checks:

- The backend boots with valid settings and refuses placeholder secrets.
- Both Vue apps complete a production build, and neither bundle contains an `x-api-key` header or a placeholder key.
- `scripts/check-syntax.sh` and `scripts/check-secrets.sh` pass.

**Before merging**, start the isolated test stack with `docker compose -f infra/docker/docker-compose.test.yml up -d` and run `bash tests/run-tests.sh all`.

## Not addressed in this branch

| Area | Item |
| --- | --- |
| Dependencies | nodemailer has High advisories; the fix needs a major upgrade to ≥ 10.3.1 |
| Dependencies | `node:20` and `mysql:8.0.36` base images are end-of-life |
| Dependencies | `package-lock.json` is gitignored, so dependency versions aren't pinned |
| Production config | `docker-compose.prod.yml` won't start as written; `Dockerfile.prod` lacks the `VITE_*` build args |
| Production config | The frontends' nginx config has no Content Security Policy |
| Database | institution-api connects to MySQL as root and shares a database user |
| Backups | Backups are unencrypted, and restores don't check integrity |
| Monitoring | Services mount `docker.sock`; Prometheus runs with `--web.enable-lifecycle`; Grafana has a default password; Loki has no authentication |
| CI | GitHub Actions aren't pinned to commit SHAs, Trivy doesn't block builds, and CI doesn't run on `dev` |
| Consensus | Not Byzantine fault tolerant: a validator trusted on first use can still add empty blocks |
| Trust model | Whoever runs the backend holds `NULLIFIER_SECRET` and the election keys, so they can link voters to nullifiers and decrypt ballots. Removing this needs blind signatures or threshold decryption |
| Privacy | Mining a block per vote leaves a timing link between a voter's request and their block |
