# Changelog

All notable changes to this project are recorded here.

## Unreleased

### Added

- Unit tests (`node --test tests/unit/`): the backend and the blockchain node
  must agree on the vote signing format, and node storage must survive restarts.

- Voters can vote from a new device. When a browser has no voting keys, the
  vote page creates a new signing key and registers it with
  `PUT /api/users/me/signing-key`, after the account password and a code sent
  by email (`POST /api/users/me/signing-key/code`).

### Changed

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
