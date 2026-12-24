# Environment Variables

## Root `.env`

Source of truth: `.env.example` in project root. Copy to `.env` before starting.

### Node

| Variable   | Default       | Description  |
| ---------- | ------------- | ------------ |
| `NODE_ENV` | `development` | Runtime mode |

### Service Ports

Every port is configurable via `.env`. Defaults shown below:

| Variable                | Default | Description                         |
| ----------------------- | ------- | ----------------------------------- |
| `BACKEND_PORT`          | `3000`  | Backend listen port                 |
| `FRONTEND_PORT`         | `5173`  | Frontend dev server port            |
| `ADMIN_PANEL_PORT`      | `5174`  | Admin panel port                    |
| `INSTITUTION_PORT`      | `4000`  | Institution API port                |
| `BLOCKCHAIN_NODE1_PORT` | `3001`  | Primary blockchain node             |
| `BLOCKCHAIN_NODE2_PORT` | `3002`  | Blockchain node 2                   |
| `BLOCKCHAIN_NODE3_PORT` | `3003`  | Blockchain node 3                   |
| `BLOCKCHAIN_NODE4_PORT` | `3004`  | Blockchain node 4                   |
| `PMA_HOST_PORT`         | `8080`  | phpMyAdmin host port                |

### Monitoring Ports

| Variable             | Default | Description   |
| -------------------- | ------- | ------------- |
| `PROMETHEUS_PORT`    | `9090`  | Prometheus UI |
| `GRAFANA_PORT`       | `3030`  | Grafana UI    |
| `CADVISOR_PORT`      | `8081`  | cAdvisor UI   |
| `NODE_EXPORTER_PORT` | `9100`  | Node exporter |
| `LOKI_PORT`          | `3100`  | Loki HTTP API |

### Node Environment

| Variable        | Default       | Description                          |
| --------------- | ------------- | ------------------------------------ |
| `NODE_ENV`      | `development` | Runtime mode                         |
| `DEV_OTP_DEBUG` | `false`       | Log OTP codes to console for dev use. Ignored when `NODE_ENV=production`; OTPs are never logged otherwise |

### Backend (port ${BACKEND_PORT})

| Variable               | Default                                                | Description                                            |
| ---------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| `JWT_SECRET`           | `change-me-to-a-random-secret-at-least-32-chars`       | JWT signing key (placeholder rejected at startup)      |
| `NULLIFIER_SECRET`     | `change-me-to-another-random-secret-at-least-32-chars` | HMAC key for server-derived nullifiers and, through a separate derived key, the audit log hashes (required, separate from JWT; placeholder rejected). Never change it on a live system |
| `FRONTEND_URL`         | `http://localhost:5173`                                | Voter app URL (the admin panel build links to it)      |
| `ADMIN_PANEL_URL`      | `http://localhost:5174`                                | Admin panel URL                                        |
| `INSTITUTION_API_URL`  | `http://institution-api:4000`                          | Institution API host                                   |
| `BACKEND_URL`          | `http://backend:3000`                                  | Internal backend URL                                   |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:5173,http://localhost:5174`          | Comma-separated browser origins the backend accepts. Only the backend uses it: the other services are never called from a browser |
| `BLOCKCHAIN_API_KEY`   | _(required)_                                           | API key for blockchain-node requests (backend → node)  |
| `VOTE_AUTHORITY_PRIVATE_KEY` | _(generated)_                                  | Base64 PKCS#8 P-256 key; signs ledger vote transactions (backend only) |
| `TALLY_KEY_ENCRYPTION_KEY` | _(generated)_                                    | 64 hex chars; encrypts election private keys at rest. Store outside the DB and its backups |
| `TRUST_PROXY`          | _(unset = off)_                                        | Set to `1` only when a reverse proxy (nginx) is in front and overwrites `X-Forwarded-For`. When off, client-supplied `X-Forwarded-For` is ignored |
| `RATE_LIMIT_GENERAL_MAX` | `100000`                                             | Requests per IP per 15 min. Sized for a campus that shares one public address |
| `RATE_LIMIT_AUTH_IP_MAX` | `6000`                                               | Login, registration and email-code requests per IP per 15 min (per-account limits apply on top) |
| `RATE_LIMIT_LOOKUP_MAX` | `6000`                                                | Directory lookups per IP per 15 min |
| `RATE_LIMIT_VOTE_MAX`  | `10`                                                   | Vote attempts per **account** per hour |

### MySQL

Two sets — `DB_*` for application use, `MYSQL_*` for Docker image.

| Variable              | Default          | Description                                 |
| --------------------- | ---------------- | ------------------------------------------- |
| `DB_HOST`             | `mysql`          | MySQL host (use `localhost` outside Docker) |
| `DB_PORT`             | `3306`           | MySQL port                                  |
| `DB_USER`             | `voting_user`    | Application DB user                         |
| `DB_PASSWORD`         | `change-me`      | Application DB password                     |
| `DB_NAME`             | `voting_db`      | Application DB name                         |
| `MYSQL_ROOT_PASSWORD` | `change-me`      | Docker MySQL root password                  |
| `MYSQL_DATABASE`      | `voting_db`      | Docker MySQL database                       |
| `MYSQL_USER`          | `voting_user`    | Docker MySQL user                           |
| `MYSQL_PASSWORD`      | `change-me`      | Docker MySQL password                       |
| `INSTITUTION_DB_NAME` | `institution_db` | Institution API database, created by the MySQL init script on a fresh volume (see [database/setup.md](../database/setup.md)) |

### Frontend (port ${FRONTEND_PORT})

These are baked at build time for production (Dockerfile.prod uses `ARG`).

| Variable                   | Default                 | Description         |
| -------------------------- | ----------------------- | ------------------- |
| `VITE_API_BASE_URL`        | `http://localhost:3000` | Backend API URL     |
| `VITE_FRONTEND_URL`        | value of `FRONTEND_URL` | Admin panel only: where the voter app is served. The "Blockchain Explorer" entry in the admin panel opens `<this>/explorer`. Docker Compose sets it from `FRONTEND_URL`. |

Admin panel build argument only (not read by the voter app):

| Variable          | Default | Description                                                                                  |
| ----------------- | ------- | -------------------------------------------------------------------------------------------- |
| `VITE_BASE_PATH`  | `/`     | URL path the admin panel is served under. The production image is built with `/admin/`; nginx strips the prefix. |

No node or institution API key is ever passed to the browser apps; explorers read `/api/blockchain/*` and directory admin goes through `/api/admin/institution/*`.

### Blockchain Node (port ${BLOCKCHAIN_NODE1_PORT})

| Variable              | Default                       | Description                                  |
| --------------------- | ----------------------------- | -------------------------------------------- |
| `BLOCKCHAIN_NODE_URL` | `http://blockchain-node:3001` | Internal node URL                            |
| `BLOCKCHAIN_API_KEY`  | _(required)_                  | API key for node access (`x-api-key` header) |
| `VOTE_AUTHORITY_PUBLIC_KEY` | _(generated)_          | Base64 SPKI P-256 key; nodes accept only votes signed by the matching private key |
| `NODE_VOTE_RATE_LIMIT` | `1200` | `POST /vote` requests per minute (only the backend calls it) |
| `BLOCKCHAIN_NODE1_PRIVATE_KEY` | _(generated)_ | Node 1's block-signing key (64 hex), passed to node 1 as `NODE_PRIVATE_KEY`. Keep a copy outside the server: with it, a node 1 that lost its disk gets its ledger back from the other nodes. A key already stored in the node's data wins, so on an installation that existed before this setting the value in `.env` is **not** a backup of the real key; back up the node 1 volume instead |
| `TRUSTED_VALIDATORS` | _(empty)_ | Pins validator block-signing keys: `node1=<pubhex>,node2=<pubhex>`. Empty: a node trusts the first key each validator presents. Passed to all four nodes by the compose files. |
| `NODE_ID`             | `node1`                       | Node identifier                              |
| `NODE_TYPE`           | `validator`                   | `validator` or `observer`                    |
| `PEERS`               | _(empty)_                     | Comma-separated peer URLs                    |

### Institution API (port ${INSTITUTION_PORT})

| Variable              | Default               | Description                                             |
| --------------------- | --------------------- | ------------------------------------------------------- |
| `INSTITUTION_API_KEY` | _(required)_          | API key for institution-api access (`x-api-key` header) |

### Alerts (Optional)

| Variable            | Default   | Description                                                                                   |
| ------------------- | --------- | --------------------------------------------------------------------------------------------- |
| `ALERT_WEBHOOK_URL` | _(empty)_ | Alertmanager posts alerts here as JSON. Treat it as a secret. Empty: alerts reach nobody |

### SMTP

**Required in production.** Registration codes are sent by email, so without a working SMTP setup no voter can register. In production every address, including `university.edu`, is sent through SMTP. Outside production, institutional addresses (`university.edu` family) go to Ethereal (a public test mailbox) and other addresses use SMTP when it is configured. The compose files pass these settings to the backend. They are not `:?` required, so the stack still starts without them, but registration will fail.

| Variable          | Default                    | Description      |
| ----------------- | -------------------------- | ---------------- |
| `SMTP_HOST`       | _(empty)_                  | SMTP server host |
| `SMTP_PORT`       | `587`                      | SMTP server port |
| `SMTP_SECURE`     | `false`                    | Use TLS          |
| `SMTP_USER`       | _(empty)_                  | SMTP username    |
| `SMTP_PASS`       | _(empty)_                  | SMTP password    |
| `SMTP_FROM_NAME`  | `University Voting System` | Sender name      |
| `SMTP_FROM_EMAIL` | `noreply@university.edu`   | Sender email     |

---

## Production Requirements

`docker-compose.prod.yml` has **no default values** (all `:?` required). These variables must be set in `.env`:

- All service ports (`BACKEND_PORT`, `FRONTEND_PORT`, `BLOCKCHAIN_NODE1_PORT`, `INSTITUTION_PORT`, etc.)
- `MYSQL_ROOT_PASSWORD`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD`
- `DB_HOST`, `DB_PORT`
- `JWT_SECRET`, `NULLIFIER_SECRET`
- `FRONTEND_URL`, `ADMIN_PANEL_URL`, `INSTITUTION_API_URL`
- `VITE_API_BASE_URL`
- `BLOCKCHAIN_API_KEY`
- `INSTITUTION_API_KEY`
- `CORS_ALLOWED_ORIGINS`
- `INSTITUTION_DB_NAME`

Not enforced by compose, but required for voters to register:

- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM_NAME`, `SMTP_FROM_EMAIL` (see [SMTP](#smtp-optional))

## Test Stack

`docker-compose.test.yml` is self-contained with `TEST_*` prefixed defaults:

- `TEST_MYSQL_ROOT_PASSWORD=voting_test_root_pass`
- `TEST_MYSQL_DATABASE=voting_test_db`
- `TEST_BACKEND_PORT=3005`, `TEST_FRONTEND_PORT=5175`, `TEST_INSTITUTION_PORT=4005`
- `TEST_BLOCKCHAIN_NODE1_PORT=3010` (through `_NODE4_PORT` at 3013)
- `TEST_JWT_SECRET=test-jwt-secret-for-integration-tests`
- `TEST_PMA_PORT=8081`, `TEST_ADMIN_PANEL_PORT=5176`

Run test stack without `.env`: `docker compose -f infra/docker/docker-compose.test.yml up -d`
