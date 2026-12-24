# AGENTS.md — University Blockchain Voting System

## Architecture

5 Docker services, no root package.json:

| Service         | Port      | Stack                                    | Entry                                    |
| --------------- | --------- | ---------------------------------------- | ---------------------------------------- |
| frontend        | 5173      | Vue 3 + Vite + Vuex                      | `services/frontend/`                     |
| admin-panel     | 5174      | Vue 3 + Vite + Pinia                     | `services/admin-panel/`                  |
| backend         | 3000      | Express 5 + MySQL                        | `services/backend/index.js`              |
| blockchain-node | 3001-3004 | Express 5 + LevelDB + Socket.IO          | `services/blockchain-node/index.js`      |
| institution-api | 4000      | Express 4 + MySQL (own `institution_db`) | `services/institution-api/src/server.js` |

4 blockchain nodes run for peer consensus via Socket.IO. Backend depends on MySQL, blockchain-node, and institution-api.

## Quick Start

```bash
cp .env.example .env
docker compose -f infra/docker/docker-compose.yml up --build -d
```

Services wait for healthchecks before starting. On a fresh MySQL volume the `.sql` files in `services/backend/migrations/` run via the MySQL init; `.js` migrations (upgrades for existing databases) run with `npm run migrate` in `services/backend`. The compose files run it before the backend starts; `npm run dev` outside Docker does not.

## Commands

```bash
# Full stack
docker compose -f infra/docker/docker-compose.yml --env-file .env up --build -d
docker compose -f infra/docker/docker-compose.yml --env-file .env down -v

# Backend only (local dev)
cd services/backend && npm install && npm run migrate && npm run dev

# Frontend only
cd services/frontend && npm install && npm run dev

# Health check
bash infra/scripts/docker-health-check.sh

# Seed Admin data
bash infra/scripts/docker-bootstrap.sh

# Run integration tests (requires running stack)
bash tests/run-tests.sh

# Local CI (same checks as GitHub Actions, no Docker required for static phase)
bash scripts/ci.sh

# Pre-push validation (branch name, commit message, secrets, syntax)
bash scripts/run-all-checks.sh
```

## Testing

Unit tests use Node's built-in runner (no framework, `npm test` is still a stub): `node --test "tests/unit/*.test.js"` (needs `npm ci` in `services/blockchain-node`). Integration tests are shell scripts:

- `tests/run-tests.sh` — interactive test runner (menu or `all` to run everything)
- `tests/categories/smoke-test.sh` — quick smoke test (health, login, vote, double-vote)
- `tests/categories/integration-test.sh` — full vote lifecycle, blockchain, audit trail
- `tests/categories/attack-test.sh` — tampered ballot, replay, SQLi, no-auth, JWT, rate-limit
- `tests/categories/detection-test.sh` — node health, chain consistency, Merkle stats
- `tests/categories/security-suite.sh` — no-auth vote, nullifier uniqueness, XSS, rate-limit
- `tests/categories/resilience-test.sh` — node restart, sync, backend restart

Requires Docker stack running. Use `docker compose -f infra/docker/docker-compose.test.yml up -d` for isolated test stack (ports 3005/3010-3013/4005/3307 instead of defaults).

## Database

- MySQL 8.4 with database name `voting_db` (default, set via `DB_NAME` env var)
- Schema in `services/backend/migrations/*.sql` (auto-run on Docker init + backend boot, also run by `npm run migrate`)
- Seeding: `bash infra/scripts/docker-bootstrap.sh`
- Access: phpMyAdmin at `localhost:8080`

## Key Conventions

- **Crypto**: ECDSA P-256 signatures (client-side via Web Crypto API), RSA-OAEP 2048-bit ballot encryption
- **Nullifiers**: SHA-256 hash for double-vote prevention — never reuse nullifiers
- **Transaction hashes**: Deterministic SHA-256 of `{electionId, nullifier, encryptedBallot, timestamp}`
- **Blockchain**: Custom PoW with LevelDB persistence, Merkle tree vote verification
- **Auth**: JWT with ECDSA verification, rate-limited endpoints
- **PRs**: Must follow Conventional Commits (`feat:`, `fix:`, etc.) — enforced by CI. PR descriptions must reference an issue (`Closes #N`)

## File Layout

```text
services/
  backend/         # API routes in routes/, utils/signing.js
  blockchain-node/ # Core in src/core/, network in src/network/, monitoring in src/monitoring/
  frontend/        # Views in src/views/, crypto services in src/services/crypto.js
  admin-panel/     # Separate Vue app, shares backend API
  institution-api/ # Mock directory API for voter registration
infra/
  docker/          # docker-compose files (main, test, monitoring, prod)
  scripts/         # Helper scripts (backup, restore, health, seed, logs)
  monitoring/      # Prometheus, Grafana dashboards, Loki config
docs/
  README.md        # Index
  architecture/    # System design, blockchain, crypto
  database/        # Schema, setup, reference
  api/             # Backend, blockchain-node, institution-api
  deployment/      # Docker, environment, setup
  development/     # Getting started, conventions, github-workflow, crypto
  testing/         # Test architecture, how to run, CI
  monitoring/      # Grafana, stack
  security/        # Threat model, audit, operations
  project/         # Structure
  knowledge/       # Academic explainers
tests/
  run-tests.sh     # Interactive test runner (menu or `all` to run everything)
  test-config.sh   # Centralized config: URLs, ports, credentials, helpers
  categories/      # Active test scripts (smoke, integration, attack, detection, security, resilience)
  unit/            # node --test unit tests (no Docker)
  results/         # Test run output (created at runtime)
```

## Gotchas

- Backend `CORS` allows `localhost:5173`, `127.0.0.1:5173`, `localhost:5174`, `127.0.0.1:5174` (fallback in dev) — add new frontend ports to `services/backend/index.js`
- Frontend and admin panel only call the backend (`VITE_API_BASE_URL`). Explorers read `/api/blockchain/*`; directory admin uses `/api/admin/institution/*`. Never pass node or institution API keys to the browser apps
- Blockchain node peer discovery uses `PEERS` env var with comma-separated URLs, staggered 2s connections
- institution-api does not create its database: on a fresh MySQL volume `services/backend/migrations/000_institution_db.sh` creates it (needs `INSTITUTION_DB_NAME` on the mysql service). The service never gets the MySQL root password
- Install githooks: `git config core.hooksPath .githooks` (pre-commit checks secrets/syntax, pre-push runs `scripts/run-all-checks.sh`)
- Convenience aliases in `.shell_aliases`: `dc` (docker compose up), `dcm` (+monitoring), `health` (health check)
- `package-lock.json` is committed in every service — install with `npm ci`; after changing dependencies run `npm install` and commit the updated lock file
- Express 5 is used in backend/blockchain-node (not 4) — middleware API differs
- Institution API uses Express 4 (different from backend)
- Frontend devtools (`vite-plugin-vue-devtools`) is off by default — enable with `VITE_DEVTOOLS=true npm run dev`
- Theme toggle: NavBar has sun/moon button. Persists to `localStorage('theme')`. Falls back to system `prefers-color-scheme`
- **Auth separation**: Frontend (5173) sends `loginType: 'voter'` — only voters can log in. Admin panel (5174) sends `loginType: 'admin'` — only admins. Backend rejects role mismatch with 403

## Forbidden Directories

Do NOT read or reference these directories unless user explicitly asks:

- `docs/archive/` — historical docs, ZIP only
- `tests/archive/` — archived test scripts
- `tests/deprecated/` — deprecated test scripts

These are preserved for reference only. All active documentation lives under `docs/` (excluding `archive/`). All active test scripts live in `tests/categories/`.
