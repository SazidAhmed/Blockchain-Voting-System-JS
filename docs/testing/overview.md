# Test Architecture Overview

## Integration-Only Testing

Unit tests use Node's built-in runner (`node --test "tests/unit/*.test.js"`, see [running-tests.md](running-tests.md)); `npm test` is still a stub in all services. All other testing is integration-only via shell scripts against a running Docker stack.

## 6 Test Categories

| Category    | File                                   | Coverage                                                 |
| ----------- | -------------------------------------- | -------------------------------------------------------- |
| Smoke       | `tests/categories/smoke-test.sh`       | Health, login, vote, double-vote, DB persistence         |
| Integration | `tests/categories/integration-test.sh` | Full vote lifecycle, blockchain propagation, audit trail |
| Attack      | `tests/categories/attack-test.sh`      | Tampered ballot, replay, SQLi, no-auth, JWT, rate-limit  |
| Detection   | `tests/categories/detection-test.sh`   | Node health, chain consistency, Merkle statistics        |
| Security    | `tests/categories/security-suite.sh`   | No-auth vote, nullifier uniqueness, XSS, rate-limit, API key required on blockchain-node and institution-api routes (S6) |
| Resilience  | `tests/categories/resilience-test.sh`  | Node restart, sync, backend restart                      |

Ledger checks use the helpers in `tests/test-config.sh`: `node_has_vote` (the
vote's transaction hash is in a mined block on that node), `nodes_agree
node_tip` (every node has the same newest block) and `node_height`. Negative
tests expect one exact status code or message, so a server error, a timeout or
a rate limit does not count as "blocked".

## Isolated Test Stack

Tests run against a separate Docker stack using offset ports — no interference with dev environment:

| Service          | Dev Port  | Test Port |
| ---------------- | --------- | --------- |
| MySQL            | 3306      | 3307      |
| Backend          | 3000      | 3005      |
| Blockchain nodes | 3001-3004 | 3010-3013 |
| Frontend         | 5173      | 5175      |
| Institution API  | 4000      | 4005      |

Defined in `infra/docker/docker-compose.test.yml`, which sets its own Compose project name, `voting-test`: separate containers, images, networks (`voting-test_backend-net`, `voting-test_frontend-net`) and volumes.

Test containers created before the project had its own name keep the fixed container names and block `up`. `tests/run-tests.sh all` removes them; by hand: `docker rm -f $(docker ps -aq --filter name=voting-test-)`. Do not use `docker compose -p docker ... down` with the test file: it would remove the development containers.

## Interactive Runner

```bash
bash tests/run-tests.sh
```

Menu-driven. Supports single category, range selection, or "Run All". Backend restarts between categories to reset rate-limiter state.

## Test Config

`tests/test-config.sh` centralizes all URLs, ports, credentials, and helper functions. Sources `.env.test` if present. Override any variable via environment.

## Seed Data

| Script                            | Data                                 | Used By                                   |
| --------------------------------- | ------------------------------------ | ----------------------------------------- |
| `infra/scripts/seed-test-data.sh` | 3 elections, 15 candidates, 6 voters | Run All (targets the isolated test stack only) |

Expected values for assertions defined in `infra/scripts/seed-test-expected-values.sh`.

## Directory Layout

```text
tests/
├── run-tests.sh              # Interactive test runner
├── test-config.sh            # Centralized config + helpers
├── categories/               # Active test scripts (6)
│   ├── smoke-test.sh
│   ├── integration-test.sh
│   ├── attack-test.sh
│   ├── detection-test.sh
│   ├── security-suite.sh
│   └── resilience-test.sh
├── archive/                  # Superseded tests (reference only)
├── deprecated/               # Removed tests (code + reasons)
└── results/                  # Timestamped test output
```
