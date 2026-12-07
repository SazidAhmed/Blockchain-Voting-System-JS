# Changelog

All notable changes to this project are recorded here.

## Unreleased

### Added

- Unit test for the tally rules (`tests/unit/ballot-count.test.js`): duplicate
  nullifiers, votes changed after signing, ballots for another election or an
  unknown candidate are not counted. The rules moved from `services/tally.js`
  to `services/ballotCount.js` unchanged so they can be tested without a
  database.
- Security suite group S6: blockchain-node routes and institution-api data
  routes must answer 401 without an API key.
- CI validates and builds the production compose stack.

- Unit tests (`node --test tests/unit/`): the backend and the blockchain node
  must agree on the vote signing format, and node storage must survive restarts.

- Voters can vote from a new device. When a browser has no voting keys, the
  vote page creates a new signing key and registers it with
  `PUT /api/users/me/signing-key`, after the account password and a code sent
  by email (`POST /api/users/me/signing-key/code`).

### Changed

- Rate limits: the per-address defaults are sized for a campus that shares one
  public address. `RATE_LIMIT_GENERAL_MAX` 1000 to 20000,
  `RATE_LIMIT_AUTH_IP_MAX` 300 to 6000 (per 15 minutes). Per-account limits
  are unchanged. The voter app refreshes the elections list every 60 s
  instead of every 15 s.
- institution-api no longer has its own rate limits. Its only caller is the
  backend, so they capped registration at about 7 students per 15 minutes for
  everyone. The `express-rate-limit` dependency is removed from that service.
- institution-api no longer receives the MySQL root password. On a fresh data
  volume MySQL creates the directory database, table and grants from
  `services/backend/migrations/000_institution_db.sh` (the mysql service needs
  `INSTITUTION_DB_NAME`; the compose files set it). Existing volumes keep
  their database and need no action. The service no longer upgrades a
  directory table created by very old versions.
- Backup and restore cover both the voting and the directory database in one
  root dump and work on any stack through `COMPOSE_FILE`, for example
  `COMPOSE_FILE=infra/docker/docker-compose.prod.yml`. Old single-database
  backups still restore.
- Production: the admin panel image is built with `VITE_BASE_PATH=/admin/` and
  nginx strips the `/admin/` prefix. MySQL `innodb_buffer_pool_size` is 512M
  in the dev, test and prod stacks. Not run yet: the production stack is still
  untested.
- Compose files: the four blockchain-node blocks and the logging blocks share
  YAML anchors. The resolved config is the same apart from the changes listed
  here.
- `scripts/check-secrets.sh` scans all tracked files, no longer skips lines
  containing `@` (database URLs with passwords), and skips only real test
  paths and `.env.example`.
- `infra/scripts/seed-test-data.sh` uses only the test stack; seed errors are
  no longer hidden by `tests/run-tests.sh`.
- Voter app: the receipt shows the receipt ID; the registration form uses the
  server's password rule.

- Production images: the voter app and admin panel run nginx as a non-root
  user on port 8080 (`nginxinc/nginx-unprivileged`) and now receive
  `VITE_API_BASE_URL` at build time (it was ignored, so bundles pointed at
  `localhost`). The reverse proxy joins the network the two apps are on.
  Backend, institution-api and blockchain-node install without dev packages.
  The production stack is untested since these changes.
- CI: the Trivy action is pinned to a commit and fails the job on fixable
  HIGH or CRITICAL findings; SARIF upload uses `codeql-action` v4. The PR
  summary comment no longer shows a green tick for the build and the security
  scan, which it never checked.

- Admin panel: "Blockchain Explorer" opens the public explorer of the voter
  app in a new tab. The admin panel had its own 1,170-line copy of the same
  page, which had to be changed in step with the original. The voter app's
  address comes from `VITE_FRONTEND_URL` (Docker Compose sets it from
  `FRONTEND_URL`).

- Results: a tally is reused for 30 seconds and concurrent requests share one
  count. Before, every view of a results page asked the blockchain node to
  mine and to send all of the election's votes.

- CI runs on `main` and `dev` (was `main` and `develop`, a branch that does not
  exist). `scripts/ci.sh` now runs the unit tests and every integration test
  category, builds with generated secrets instead of the placeholder ones the
  services refuse, and no longer deletes the development Docker volumes.

- Blockchain node stores one LevelDB key per block instead of rewriting the
  whole chain for every vote. Existing ledgers are converted on first start.
- `GET /chain` on the node accepts `?last=N` or `?from=I&limit=N`.
  `GET /api/blockchain/chain` returns the newest blocks only (default 200) with
  chain totals; the explorer has a "Load older blocks" button.

- Rate limits no longer lock out a shared campus address. Login, registration
  and email-code limits are counted per address + account, with a per-address
  ceiling. Defaults: general 1000 (was 100), lookups 100 (was 20). All are set
  with `RATE_LIMIT_*` in `.env`, which Docker Compose now passes to the backend.
- The public blockchain explorer refreshes every 30 seconds (was 10) and only
  while its tab is visible.

### Removed

- Blockchain node: coin-style transactions (`POST /transactions/new`, the
  `TRANSACTION` and `MINE` peer messages) and the unused
  `POST /nodes/register` and `POST /validators/register` routes. Votes are
  the only transaction type; a block holding anything else is rejected.
- `infra/docker/docker-compose.multi-node.yml` with `start-multi-node.sh` and
  `verify-multi-node.sh` (failed as documented), six unused
  `infra/scripts/seed-test-*.sh` scripts and `scripts/check-docker.sh`.
- institution-api demo page `/voter-picker` and `ENABLE_VOTER_PICKER`.
- `VITE_BLOCKCHAIN_URL` and `VITE_INSTITUTION_API_URL` (nothing read them).
- Admin panel routes `/elections`, `/elections/new`, `/elections/:id/edit`,
  `/audit-logs` and `/security-logs`: all opened the same dashboard tab.
- Voter app: receipt sections for a nullifier and signature that the receipt
  never contains.

- Database: tables `blind_tokens`, `vote_receipts`, `nodes`,
  `threshold_key_shares`, `tally_partial_decryptions`, `system_config`, the
  view `v_node_health`, and the `users` columns `pseudonym_id`,
  `encryption_public_key`, `mfa_enabled`, `mfa_secret`. No code read them.
  Existing databases: back up, then run `npm run migrate` in
  `services/backend` (migration `003_drop_unused_schema.js`).
- The browser no longer creates an RSA encryption keypair at registration; it
  was never used. A voter has one key, the ECDSA signing key.
  `encryptionPublicKey` is gone from the register, login and `/users/me` API.
  Keys already stored in a browser keep working.
- Dead code: `services/backend/tests/` and `services/blockchain-node/tests/`
  (manual scripts, not run by anything), three backend check scripts that
  queried columns that no longer exist, `frontend/public/test-script.js`, the
  unused admin audit store, unused key-manager and crypto functions, unused
  store actions and getters, and the `window.__vueStore` / `__authStore`
  debug globals.

### Fixed

- A failed vote (503, 429, network error) no longer replaces the vote form
  with an error box; the voter can retry without reloading. A failed
  registration-status check no longer blocks voting.
- Results pages showed "0 votes" for every candidate when the tally was
  unavailable. They now show the error and "--".
- Logging in clears keys left in memory by the previous voter on the same
  computer.
- An expired session (401) sends the voter or admin to the login page instead
  of leaving a page that looks logged in. A corrupted saved login no longer
  breaks navigation.
- Board members can use the admin panel; the panel rejected a role the backend
  accepts.
- Login accepts only the canonical institution ID. Accent variants of one ID
  matched the same account but each got its own attempt budget.
- New elections pre-register every voter account. Only accounts with an unused
  "verified" status were pre-registered, so turnout was close to 100%.
- Failed admin actions were logged with the reason `[object Object]`; the
  reason is now the HTTP status and the request body.
- Registration stores the signing key in the browser only after the server
  accepted it.

- `.env.example` lists `NODE_VOTE_RATE_LIMIT`, `TRUSTED_VALIDATORS` and
  `ENABLE_VOTER_PICKER`, so `scripts/check-env-example.sh` (a CI step) passes.

- Blockchain node: `/elections/:id/results`, `/nullifier/:nullifier`, `/peers`,
  `/peers/discovery-status`, `/security/status` and `/security/report` now
  require the API key. They answered anyone who could reach a node port. Only
  `/`, `/health` and the Prometheus metrics stay open.

- Monitoring: container alerts and dashboard panels matched a compose project
  named `voting` that does not exist, so they never showed data; they now match
  containers named `voting-*`. Removed the backend and Docker-daemon scrape
  targets (neither has a metrics endpoint, so `ServiceDown` fired forever) and
  the `BackendAPIDown` and `HighErrorRate` alerts that depended on them. The
  restart alert now counts restarts.

- Docs: `docs/architecture/crypto.md` no longer describes blind-signed
  eligibility tokens (they are not implemented) and no longer says a receipt
  cannot be matched to a transaction on the chain. It now states what protects
  ballot secrecy and what depends on trusting the operator.

- Admin audit log: starting or ending an election, deleting an election and
  releasing results are now recorded (`ACTIVATE_ELECTION`,
  `DEACTIVATE_ELECTION`, `DELETE_ELECTION`, `RELEASE_RESULTS`), including
  refused attempts. These actions left no trace before.

- When a vote reached the ledger but the database write failed, the voter's
  retry only marked them "voted". The backend now copies the on-chain vote
  into `votes_meta` and returns its receipt, so vote counts match the ledger
  and an election with such a vote can no longer be deleted as "empty".

- Integration tests can fail now. Checks that were always true (chain height
  `>= 0`, "not HTTP 500", "any error message") were replaced: the vote must be
  in a mined block on every node, all nodes must have the same newest block,
  and attack tests expect the exact status code. The node restart test fails
  when the container is not found and checks that the chain survived.

- Backup and restore scripts work. Backup read database credentials that were
  never set and left an empty dump; restore ran a command in a stopped
  container. They now use the MySQL container's own credentials, check the
  dump and archives, and save and restore all four blockchain nodes.

- Builds are reproducible: every service now commits its `package-lock.json`
  and all Dockerfiles install with `npm ci`. Before, lock files were ignored
  by git, so `npm ci` in the production images failed on a clean clone.

- Admin panel: election start and end times are sent as absolute instants, so
  an election opens at the time the admin typed in their own time zone (they
  were read as UTC). The edit form shows local time. The auto-release check
  uses the backend clock instead of MySQL `NOW()`.

- Blockchain node: votes waiting for a block are now saved to disk and
  restored on restart, and the node shuts down cleanly on `SIGTERM`. The
  backend mines waiting votes before it counts results. Before, a restart or a
  failed mine could leave a voter marked "voted" with no counted vote.

- Voter app: after a page reload the vote page now asks for the password to
  unlock the voting keys, instead of failing and asking the voter to log in
  again. The key lookup uses the institution ID.
