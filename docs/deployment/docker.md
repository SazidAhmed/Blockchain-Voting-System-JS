# Docker Deployment

## Compose Files

All files in `infra/docker/`:

| File                            | Purpose                             |
| ------------------------------- | ----------------------------------- |
| `docker-compose.yml`            | Main dev stack                      |
| `docker-compose.test.yml`       | Isolated test stack                 |
| `docker-compose.monitoring.yml` | Prometheus/Grafana/Loki             |
| `docker-compose.prod.yml`       | Production with Nginx reverse proxy |

---

## Main Stack (`docker-compose.yml`)

### Services

| Service           | Container                | Build Context                             | Default Port |
| ----------------- | ------------------------ | ----------------------------------------- | ------------ |
| mysql             | voting-mysql             | mysql:8.4.13 (image)                      | 3306         |
| phpmyadmin        | voting-phpmyadmin        | phpmyadmin:5.2 (image)                    | 8080 (host)  |
| blockchain-node   | voting-blockchain        | context: `../../services/blockchain-node` | 3001         |
| blockchain-node-2 | voting-blockchain-node-2 | same                                      | 3002         |
| blockchain-node-3 | voting-blockchain-node-3 | same                                      | 3003         |
| blockchain-node-4 | voting-blockchain-node-4 | same                                      | 3004         |
| backend           | voting-backend           | context: `../../services/backend`         | 3000         |
| frontend          | voting-frontend          | context: `../../services/frontend`        | 5173         |
| admin-panel       | voting-admin-panel       | context: `../../services/admin-panel`     | 5174         |
| institution-api   | voting-institution-api   | context: `../../services/institution-api` | 4000         |

> All ports above are defaults — override via `BACKEND_PORT`, `FRONTEND_PORT`, `BLOCKCHAIN_NODE1_PORT`, etc. in `.env`. See [environment.md](environment.md) for the full list.

### Networks

- `frontend-net` — Frontend, admin-panel, nginx only (isolated from backend services)
- `backend-net` — Backend, blockchain-node, institution-api, MySQL (bridged to frontend-net via backend)

Network segmentation: Frontend containers cannot directly reach MySQL or blockchain nodes.

### Volumes

- `mysql_data` — MySQL persistence
- `blockchain_data`, `blockchain_data_2`, `blockchain_data_3`, `blockchain_data_4` — LevelDB per node

### Health Checks

| Service         | Endpoint            | Interval | Retries | Notes                                  |
| --------------- | ------------------- | -------- | ------- | -------------------------------------- |
| mysql           | `mysqladmin ping`   | 10s      | 10      |                                        |
| blockchain-node | `GET /health`       | 15s      | 5       | Public endpoint, no auth required      |
| backend         | `GET /health`       | 15s      | 5       | Public endpoint                        |
| institution-api | `GET /api/health`   | 15s      | 5       | Public endpoint                        |
| frontend        | `wget 127.0.0.1:80` | 15s      | 5       | Alpine images: use IP not localhost    |
| admin-panel     | `wget 127.0.0.1:80` | 15s      | 5       | Alpine images: use IP not localhost    |
| phpmyadmin      | `curl localhost:80` | 15s      | 5       | Uses curl (wget not in phpmyadmin img) |

**Note:** Blockchain nodes 2-4 use the same `/health` endpoint. The `/node` endpoint requires `apiKeyAuth` and cannot be used for healthchecks.

### Startup Order

```text
mysql (healthy) → phpmyadmin
mysql (healthy) → institution-api (healthy)
mysql (healthy) + blockchain-node (healthy) + institution-api (healthy) → backend (healthy)
backend → frontend, admin-panel
```

### Environment Variables (per service)

**mysql**: `MYSQL_ROOT_PASSWORD`, `MYSQL_DATABASE`, `MYSQL_USER`, `MYSQL_PASSWORD` — all from `.env` with defaults.

**blockchain-node**: `NODE_ID=node1`, `PORT=3001`, `PEERS` (URLs of other 3 nodes), `NODE_ENV`, `TRUSTED_VALIDATORS` and `NODE_VOTE_RATE_LIMIT` (shared by all four nodes; empty and `1200` are the defaults).

**backend**: `DB_HOST=mysql`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `JWT_SECRET`, `NULLIFIER_SECRET`, `VOTE_AUTHORITY_PRIVATE_KEY`, `BLOCKCHAIN_NODE_URL`, `BLOCKCHAIN_API_KEY`, `INSTITUTION_API_KEY`, `FRONTEND_URL`, `ADMIN_PANEL_URL`, `INSTITUTION_API_URL`, `CORS_ALLOWED_ORIGINS` (read only by the backend), and the `SMTP_*` settings. Production needs SMTP: without it no voter can register.

**frontend**: `VITE_API_BASE_URL`.

**admin-panel**: `VITE_API_BASE_URL` (build args: `VITE_FRONTEND_URL`, `VITE_BASE_PATH=/admin/` in the prod stack).

**institution-api**: `DB_HOST=mysql`, `DB_USER`, `DB_PASSWORD`, `DB_NAME=institution_db`, `INSTITUTION_API_KEY`, `NODE_ENV` (in production an empty directory is not seeded; see [api/institution-api.md](../api/institution-api.md#database)). It has no MySQL root access; its database is created by the mysql init script (see [database/setup.md](../database/setup.md)).

---

## Test Stack (`docker-compose.test.yml`)

Isolated stack with `voting-test-*` naming. All ports shifted to avoid conflict:

| Service         | Port      |
| --------------- | --------- |
| mysql           | 3307      |
| phpmyadmin      | 8081      |
| blockchain-node | 3010-3013 |
| backend         | 3005      |
| frontend        | 5175      |
| admin-panel     | 5176      |
| institution-api | 4005      |

Compose project: `voting-test` (the other stacks use the default, `docker`), so its networks are `voting-test_backend-net` and `voting-test_frontend-net` and its volumes `voting-test_mysql_test_data` and `voting-test_blockchain_test_data*`.

---

## Monitoring Stack (`docker-compose.monitoring.yml`)

Extends main stack. Includes:

| Service        | Port | Purpose                  |
| -------------- | ---- | ------------------------ |
| prometheus     | 9090 | Metrics collection       |
| grafana        | 3030 | Dashboards               |
| cadvisor       | 8081 | Container metrics        |
| node-exporter  | 9100 | Host metrics             |
| mysql-exporter | 9104 | DB metrics               |
| loki           | 3100 | Log aggregation          |
| promtail       | —    | Log shipper              |

```bash
docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.monitoring.yml --env-file .env up -d
```

Networks: `monitoring` (new bridge) + `backend-net` (external). Volumes: `prometheus_data`, `alertmanager_data`, `grafana_data`, `loki_data`, `promtail_data`.

Grafana login: `admin` / `GRAFANA_ADMIN_PASSWORD` from `.env`.

To stop only the monitoring services, name them (`down` with both files would stop the voting system too):

```bash
docker compose -f infra/docker/docker-compose.yml -f infra/docker/docker-compose.monitoring.yml --env-file .env rm -sf prometheus alertmanager grafana cadvisor node-exporter mysql-exporter loki promtail
```

---

## Production Stack (`docker-compose.prod.yml`)

Hardened for production. Key differences from main:

- **No default env values** — all vars required (no `:-` fallbacks)
- **No exposed ports** except Nginx (80, 443)
- **No source code bind mounts** — only the migration scripts and the nginx config, certificates and logs
- **Frontend uses** `Dockerfile.prod` (static build, not dev server). The voter app and admin panel images are built on `nginxinc/nginx-unprivileged`: nginx runs as the `nginx` user, not root, and listens on **8080** inside the container. `VITE_API_BASE_URL` (and `VITE_FRONTEND_URL` for the admin panel) are passed as build args and baked into the bundle. The admin panel is built with `VITE_BASE_PATH=/admin/` and served under `/admin/`; nginx strips the prefix.
- **Backend, institution-api and blockchain-node** production images install with `npm ci --omit=dev`.
- **Checked on 2026-12-24** on one ARM machine with test secrets: start of the full stack with monitoring, access through nginx, rebuilding the backend, backup and restore. Not checked: real certificates and sending email.
- **SMTP is required:** `SMTP_*` are passed to the backend but not `:?` required, so compose still starts without them. Without a working SMTP setup, registration codes cannot be sent and no voter can register. Check the backend log after start.
- **Nginx reverse proxy** with SSL termination

The configuration is `infra/docker/nginx/nginx.conf`: port 80 redirects to HTTPS, `/` goes to the voter app, `/admin/` to the admin panel and `/api/` to the backend. Container addresses are looked up again every 10 seconds, so a rebuilt container is found without restarting nginx.

Nginx expects SSL certs in `./nginx/ssl/` and logs in `./nginx/logs/`.

---

## Commands

All commands below require `--env-file` (compose interpolates `.env` vars from the compose file's directory otherwise):

```bash
# Start (first time builds images)
docker compose -f infra/docker/docker-compose.yml --env-file .env up --build -d

# Stop and remove containers
docker compose -f infra/docker/docker-compose.yml --env-file .env down

# Stop and destroy volumes (DELETES DATA)
docker compose -f infra/docker/docker-compose.yml --env-file .env down -v

# View logs (all)
docker compose -f infra/docker/docker-compose.yml --env-file .env logs -f

# View logs (single service)
docker compose -f infra/docker/docker-compose.yml --env-file .env logs -f backend

# Rebuild single service
docker compose -f infra/docker/docker-compose.yml --env-file .env up --build backend

# Rebuild without cache
docker compose -f infra/docker/docker-compose.yml --env-file .env build --no-cache backend

# Execute command in container (uses container env, --env-file optional)
docker compose -f infra/docker/docker-compose.yml exec backend sh

# Run migrations manually
docker compose -f infra/docker/docker-compose.yml exec backend npm run migrate
```

---

## Upgrading MySQL from 8.0 to 8.4

The stack runs MySQL 8.4.13 (LTS), and Node 24 for all Node images. Upgrading an existing data volume is a one-way step: the 8.4 server upgrades the data files on its first start, and 8.0 cannot read them afterwards. Take a backup first.

1. Back up while the old 8.0 stack is still running. Use the compose file of your stack (`COMPOSE_FILE` defaults to the dev stack):

   ```bash
   COMPOSE_FILE=infra/docker/docker-compose.prod.yml bash infra/scripts/docker-backup.sh
   ```

   Keep the archive in `./backups/` and copy it off the server.
2. Pull the new code, stop the stack, and start it with the new images:

   ```bash
   docker compose -f infra/docker/docker-compose.prod.yml --env-file .env up --build -d
   ```

3. MySQL upgrades the data by itself at the first start. Check `docker compose ... logs mysql` for the upgrade messages and wait until the `mysql` service is healthy, then run `bash infra/scripts/docker-health-check.sh`.

Going back to 8.0 is not possible on the upgraded volume. Restore the backup into an 8.0 volume if you need to return to the old version.
