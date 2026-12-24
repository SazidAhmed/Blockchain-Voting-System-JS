# Changelog

All notable changes to this project are recorded here.

## Unreleased

### Upgrade notes

- **Back up before you start this version.** MySQL moves from 8.0 to 8.4 and
  upgrades its data on the first start. It cannot go back to 8.0. See
  `docs/deployment/docker.md`.
- **An existing database needs migrations 004 to 008.** The compose files run
  `npm run migrate` before the backend starts. If you start the backend another
  way, run it first: without 006 every logged-in request fails. See
  `docs/deployment/setup.md`.
- **Production needs `SMTP_*` in `.env`**, or no voter can register or reset a
  password.
- **A new production directory is empty.** Add the real members in the admin
  panel before voters register.
- `NULLIFIER_SECRET` now also keys the audit log hashes. Do not change it.
- Run `bash infra/scripts/generate-secrets.sh .env` to add
  `BLOCKCHAIN_NODE1_PRIVATE_KEY`. A node that already has data keeps its stored
  key, so for existing installations the volume backup stays the key backup.

### Added

- Admin Results tab and voter result pages warn when the votes on the ledger do
  not match the database. The backend already found this; no page showed it.
- Unit tests for admin access and forged tokens, CSRF, rate-limit keys,
  registration, signing-key replacement, election status, release, candidate and
  audit log rules, validator keys, and the node's vote and mine routes.

- Voters can reset a forgotten password with an 8-digit code sent by email
  ("Forgot password?" on the login page). Afterwards they set up the device
  again before voting. Admin accounts cannot be reset by email.
- Admin panel: "Change password". `POST /api/users/change-password` also works
  for voters. A change or reset ends every older session.
- Node endpoint `GET /elections/:id/vote-count`: the number of mined votes
  without the votes.
- Unit tests for suspended accounts, password change and reset, the vote repair
  path, background mining, the real browser vote code, election create and
  delete, the linked admin log, the tally count and peer health.

- `npm run admin:create` creates the first admin in production. It deletes
  nothing and prints a random password once.
- `BLOCKCHAIN_NODE1_PRIVATE_KEY`: a node 1 that lost its disk gets its ledger
  back from the other nodes.
- `GET /api/elections/my-votes`: the elections the caller has voted in.
- Alertmanager sends alerts to `ALERT_WEBHOOK_URL`. New alerts: nodes with
  different chain heights, unhealthy peers, votes waiting too long.
- "Load more" for elections in the voter app; older ones were unreachable.
- Unit tests for the vote connection pool, sessions per app, email codes,
  audit tampering, rejected chains and nodes that catch up.

- Unit test for the tally rules (`tests/unit/ballot-count.test.js`): duplicate
  nullifiers, votes changed after signing, ballots for another election or an
  unknown candidate are not counted. The rules moved from `services/tally.js`
  to `services/ballotCount.js` unchanged so they can be tested without a
  database.
- Security suite group S6: blockchain-node routes and institution-api data
  routes must answer 401 without an API key.
- CI validates and builds the production compose stack.

- Unit tests (`node --test "tests/unit/*.test.js"`): the backend and the blockchain node
  must agree on the vote signing format, and node storage must survive restarts.

- Voters can vote from a new device. When a browser has no voting keys, the
  vote page creates a new signing key and registers it with
  `PUT /api/users/me/signing-key`, after the account password and a code sent
  by email (`POST /api/users/me/signing-key/code`).

### Changed

- Registration and new-device codes have 8 digits (were 6). A 6-digit code sent
  just before the update no longer works; ask for a new one.
- `RATE_LIMIT_LOOKUP_MAX` defaults to 6000 (was 100). One campus address could
  register only 100 students per 15 minutes.
- An election starts only with at least 2 candidates and an end date in the
  future.
- Audit Logs shows the actions of every admin, with the name. Its filters search
  all rows instead of the 20 on screen.
- `GET /api/elections/admin/all` no longer counts votes per candidate; the admin
  panel loads the count of the selected election. Ten large elections could take
  longer than the 30-second limit.
- The database pool queues 1000 requests (was 50), and a vote waits 5 seconds
  for the node (was 15), so a slow node no longer breaks login and other pages.
- The test stack has its own Compose project, `voting-test`. Before, running the
  tests removed the development or production containers. Old
  `docker_*_test_*` volumes are left over and can be deleted.
- Backups stop one blockchain node at a time so that the copy is readable.
  Voting answers "try again" while node 1 is stopped.

- Docker images and CI use Node 24, MySQL 8.4 LTS and nginx 1.30. Node 20 and
  MySQL 8.0 no longer get security fixes.
- Votes are confirmed as soon as they are saved. Mining runs afterwards, one run
  at a time. Before, voters waited for it, and slow mining could turn an
  accepted vote into an error.
- Login counts only failed tries, 30 per 15 minutes (was 10 tries of any kind).
  New-device codes are limited per user.
- Admin log rows are linked to each other, so a removed or changed row is found.
  Removing the newest rows still cannot be detected.
- Results ask the node for the vote count first and download the votes only when
  the count changed.
- `docs/security/operations.md`: every command now matches the real services,
  routes, limits and backup files.

- An active election becomes `completed` within a minute of its end date, and
  its results are released. The voter app offers a ballot only between the
  start and end date.
- Candidates can be added or deleted only while an election is pending and not
  locked. Deleting one after the end changed the result.
- `GET /api/elections` lists active, then pending, then other elections;
  `limit` is at most 200.
- Both web apps send `x-client-app`, so an admin session no longer takes over
  the voter app in the same browser. Logout ends only that app's session.
- Audit log hashes are keyed (HMAC) and cover the whole row and chain. Older
  rows are shown as "cannot be checked".
- Passwords use native `bcrypt` instead of `bcryptjs` (same hashes), and
  ballots are counted in steps, so logins and tallies no longer block other
  requests. `nodemailer` is 10.x.
- Blockchain node: `elliptic` is replaced by Node's own `crypto` with the same
  key and signature formats. Checking 500 blocks takes about 20 ms, not 810 ms.
- Security tests A4, A6 and S1 send a valid CSRF token and require 401; before,
  they passed even without a login check.

- Rate limits: the per-address defaults are sized for a campus that shares one
  public address. `RATE_LIMIT_GENERAL_MAX` 1000 to 100000,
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
  in the dev, test and prod stacks.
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

- Node routes `/merkle/block`, `/merkle/election`, `/merkle/proof`,
  `/merkle/verify`, `/merkle/batch-verify`, `/metrics/json` and
  `/metrics/blocks`, which nothing called. The docs no longer promise Merkle
  proofs. Every block keeps its Merkle root.
- Backend routes `/api/users/auth/logout` and
  `/api/elections/admin/security-logs`, `services/backend/scripts/check/`, the
  unused `keys` mounts, `services/blockchain-node/start.sh` and
  `services/institution-api/index.js`.

- Node security monitor with `/security/status` and `/security/report`. It cut
  off honest nodes whose clock was 1 to 2 minutes fast until they were
  restarted. Every block and vote from a peer is still fully validated.
- Node metrics that always showed 0 (Byzantine attacks, transaction latency,
  network latency, transaction counts), their dashboard panels and
  `GET /metrics/transactions`.
- `cors` in the blockchain node and institution-api. Only the backend is called
  by browsers and reads `CORS_ALLOWED_ORIGINS`.

- `generate-election-keys.js` (it replaced the public key of every election and
  made later votes unreadable), `create-test-election.js`,
  `create-receipt-test-election.js/.sql` and `second-user-reference.js`.
- Node metrics that were never filled: `blockchain_peer_latency_ms` and
  `blockchain_invalid_transactions_rejected_total`.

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

- Admin panel: the saved light or dark theme was lost on reload, and on a dark
  system the first click on the theme button did nothing. Date pickers and
  scrollbars now follow the theme in both web apps.
- Admin audit log: a refused action shows the reason (it was `HTTP 403: {}`),
  and a created election is logged with its ID.
- Admin panel: the member totals were wrong after adding or deleting a member
  while searching.
- Candidates on the vote page can be chosen with the keyboard and are announced
  by screen readers.
- Blockchain nodes no longer log "Rejected block" for a block they already have,
  and the peer connection counter is right (it said `[4/3]`).
- `docker-health-check.sh` shows CPU and memory again.
- `elections-rules.test.js` failed when the project had a `.env` file.

- The backend and institution-api could not log in to MySQL 8.4 on a fresh
  start, because the current `mysql2` refuses its default login without TLS. The
  settings are now in one file, `services/backend/config/dbConnection.js`.
- CI never ran the unit tests: Node 24 does not accept a folder after
  `node --test`. The pull request checks never ran either, because of a syntax
  error in `pr-automation.yml`.
- Production could not start: the health check of institution-api could never
  pass, so the backend waited for it forever. On ARM servers the blockchain
  nodes also crashed; their production image is now based on Debian, not Alpine.
- Loki and Promtail stopped at startup because of wrong settings.
- A new installation with Docker Desktop on macOS stopped at the first start:
  MySQL could not run `000_institution_db.sh`.
- "Forgot password" failed with a CSRF error on the first click in a fresh
  browser.
- `docker-start.bat` deleted all users on every rebuild. It no longer runs the
  seeder, and it stops when startup fails or secrets are missing.
- Removing a candidate in the edit form and pressing Reset could delete that
  candidate on a later save.
- The admin Results tab showed "0 votes" when the votes could not be counted.
- Candidates could change just after an election was activated. The check and the
  write now happen together, and added candidates follow the same rules as in a
  new election.
- The secret scan never found private keys or unquoted secrets. It now does, and
  prints only the line number.
- The health check stopped at the first dead service, and the monitoring start
  script always ended in an error.
- MySQL metrics never arrived: the exporter used settings its version does not
  read. Promtail could not save its position.
- nginx answered 502 after the backend container was rebuilt.
- Members with an email of 101 to 120 characters could not register (migration
  008). Passwords over 255 characters could be set but not used to log in.
- Stopping the backend lets running requests finish. It and the migration script
  now use `DB_PORT`.
- Blockchain nodes no longer log an error for every relayed copy of a vote.

- Production did not pass the email settings to the backend, so nobody could
  register.
- Production filled an empty voter directory with 500 sample members.
- A suspended account could still log in and vote. It is now refused everywhere,
  also with a session that is already open.
- A voter whose device clock was 2 minutes fast or 15 minutes slow could never
  vote. Votes now carry the server's time.
- Anyone who knew an ID could use up that voter's new-device code.
- A locked election could be deleted.
- A failure while creating an election could leave it without candidates.
- `npm run migrate:status` showed finished `.js` migrations as pending.
- `TRUSTED_VALIDATORS` and `NODE_VOTE_RATE_LIMIT` in `.env` never reached the
  nodes.
- `blockchain_unhealthy_peers` stayed above 0 after a peer recovered, so its
  alert kept firing. The average block time was wrong.
- Directory values longer than their column gave a server error; the form and
  both APIs now name the limit.

- Repeat votes could freeze the backend: the vote route held a database
  connection while it waited for a second one for the audit log.
- Other nodes silently stopped copying node 1's ledger when two blocks arrived
  close together, or once the chain passed 1 MB.
- Votes are forced to disk before they are confirmed, so a power cut cannot
  lose them.
- Names with an apostrophe, `&` or `/` were shown broken and got worse with
  every edit. Migration 004 repairs saved text.
- A vote that was recorded although the reply got lost now shows its receipt
  instead of an error.
- The admin election list multiplied candidates, registrations and votes in one
  query; it now counts them separately.
- The elections page sends one status request per refresh instead of one per
  election.
- Audit events could be lost when two were written at once, and "Verify"
  failed with an error for failed actions.
- Production nginx lacked the rights it needs to start.
- The blockchain dashboard showed fixed numbers for nodes and votes.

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
