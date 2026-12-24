# Setup Guide

## Prerequisites

- Docker Desktop (includes Docker Compose)
- Node.js 24 (local dev only; the Docker images use Node 24)
- Ports free: 3000, 3001-3004, 3306, 5173, 5174, 4000, 8080
- 4 GB+ free RAM

---

## Full Stack (Docker)

### 1. Clone

```bash
git clone https://github.com/SazidAhmed/Blockchain-Voting-System-JS.git
cd Blockchain-Voting-System-JS
```

### 2. Environment

```bash
cp .env.example .env
```

Edit `.env` to change secrets (JWT_SECRET, DB passwords, BLOCKCHAIN_API_KEY, INSTITUTION_API_KEY). Defaults work for local dev.

### 3. Start

```bash
docker compose -f infra/docker/docker-compose.yml up --build -d
```

First build takes 2-3 minutes. A fresh MySQL volume is initialised from the `.sql` files in `services/backend/migrations/`; an existing database is upgraded by `npm run migrate`, which the compose files run each time before the backend starts.

The stack runs MySQL 8.4. An existing 8.0 data volume is upgraded in place on the first start and cannot be reverted: back up first, see [Upgrading MySQL from 8.0 to 8.4](docker.md#upgrading-mysql-from-80-to-84).

### Upgrading an existing installation (security hardening)

These changes are not backward compatible with existing data. On an existing checkout:

1. **Regenerate secrets.** Run `bash infra/scripts/generate-secrets.sh .env`. It replaces every `change-me` placeholder and adds `NULLIFIER_SECRET`, `TALLY_KEY_ENCRYPTION_KEY` and the `VOTE_AUTHORITY_*` key pair. Services now refuse to start with placeholder secrets. Remove `VITE_BLOCKCHAIN_API_KEY` and `VITE_INSTITUTION_API_KEY` from `.env`; browsers no longer receive any API key.
2. **Reset ledger data.** The genesis block and the block-hash format changed, and vote transactions now need a vote-authority signature. A node with old data refuses to start. Run `docker compose -f infra/docker/docker-compose.yml down -v` (this also resets MySQL; if MySQL passwords were regenerated, it is required anyway).
3. **If you keep an existing database**, run `npm run migrate` in `services/backend` (adds `otp_codes.verification_token_hash`), then `node scripts/wrap-election-keys.js --apply` to encrypt stored election private keys.
4. **Seed an admin** with `bash infra/scripts/docker-bootstrap.sh`. The admin password is now random and printed once, unless `SEED_ADMIN_PASSWORD` is set.
5. **In production**, keep `TRUST_PROXY=1` only behind the provided nginx (it overwrites `X-Forwarded-For`), and pin node keys with `TRUSTED_VALIDATORS` (each node's key is returned by `GET /node`).
6. **In production, set SMTP.** Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` (and `SMTP_FROM_EMAIL`) in `.env`. Registration codes are sent by email; without SMTP no voter can register. Compose does not stop the stack without them.

### Upgrading to keyed audit hashes

The compose files run the migrations before the backend starts. To run them by hand, or to check them afterwards:

```bash
docker compose -f infra/docker/docker-compose.yml --env-file .env exec backend npm run migrate
```

- **004** repairs election and candidate text that was saved HTML-escaped (`O&#x27;Brien` becomes `O'Brien`).
- **005** widens the audit hash columns and keeps milliseconds. Until it has run, MySQL refuses new `audit_logs` and `admin_audit_logs` rows: requests still work, but those events are only in the backend's console log.
- **006** adds `users.password_changed_at` (password change and reset) and widens `otp_codes.institution_id` to 64 characters for the `RESET:<ID>` key. Until it has run, every authenticated request fails, because the auth middleware reads the new column. If you start the backend without the compose files, run the migrations first.
- **007** adds `admin_audit_logs.previous_hash`, which links each admin audit row to the one before it. Until it has run, MySQL refuses new `admin_audit_logs` rows. Rows written before it stay as they are (unlinked); they are accepted only before the first linked row.
- **008** widens `users.email` to 120 characters, the length the institutional directory allows. Until it has run, a member with a longer address cannot register.

Audit rows written before the upgrade show as "cannot be checked". `NULLIFIER_SECRET` now also keys the audit hashes, so changing it makes every existing row fail the check. Do not go back to an older version and then forward again: unkeyed rows after keyed ones count as tampering.

### 4. Verify

```bash
bash infra/scripts/docker-health-check.sh
```

Expected: all containers `(healthy)`.

Access:

| Service         | URL                                   |
| --------------- | ------------------------------------- |
| Frontend        | <http://localhost:5173>               |
| Admin Panel     | <http://localhost:5174>               |
| Backend API     | <http://localhost:3000/api/elections> |
| Blockchain Node | <http://localhost:3001/node>          |
| phpMyAdmin      | <http://localhost:8080>               |
| MySQL           | localhost:3306                        |

### 5. Seed Admin Data

```bash
bash infra/scripts/docker-bootstrap.sh
```

---

## Local Development (No Docker)

### Backend Only

```bash
cd services/backend
npm install
cp .env.example .env      # edit DB credentials
npm run migrate
npm run dev
```

Requires MySQL running on host. Listens on port 3000.

### Frontend Only

```bash
cd services/frontend
npm install
npm run dev
```

Listens on port 5173. Point `VITE_API_BASE_URL` at running backend.

### Blockchain Node Only

```bash
cd services/blockchain-node
npm install
npm run dev
```

Listens on port 3001. LevelDB data in `./data/`. Requires `BLOCKCHAIN_API_KEY` env var for API access.

---

## Production

```bash
cp .env.example .env
# Edit ALL secrets and URLs in .env (no defaults for production)
docker compose -f infra/docker/docker-compose.prod.yml up --build -d
```

Create the first admin. The seed script refuses to run in production; this one deletes nothing and prints a random password once:

```bash
docker compose -f infra/docker/docker-compose.prod.yml --env-file .env exec \
  -e ADMIN_ID=ADMIN001 -e ADMIN_EMAIL=admin@example.edu backend npm run admin:create
```

Create `infra/docker/nginx/ssl/` and place SSL certs there. Frontend uses `Dockerfile.prod` (static build). Only Nginx ports (80, 443) are exposed.

---

## Run Tests

```bash
docker compose -f infra/docker/docker-compose.test.yml up -d
bash tests/run-tests.sh
```

Or run all: `bash tests/run-tests.sh all`.

---

## Troubleshooting

### Port conflicts

```powershell
# Windows — find and kill process on port
netstat -ano | findstr :3000
taskkill /PID <PID> /F
```

### Docker not running

```bash
docker info
# Should not error. Start Docker Desktop if needed.
```

### Container won't start

```bash
# Check logs
docker compose -f infra/docker/docker-compose.yml logs <service>

# Rebuild without cache
docker compose -f infra/docker/docker-compose.yml build --no-cache <service>
```

### MySQL not healthy

```bash
docker compose -f infra/docker/docker-compose.yml logs mysql | grep "ready for connections"
docker compose -f infra/docker/docker-compose.yml restart backend
```

### Migration errors

```bash
docker compose -f infra/docker/docker-compose.yml exec backend npm run migrate
docker compose -f infra/docker/docker-compose.yml exec backend npm run migrate:status
```

### Reset everything (DELETES DATA)

```bash
docker compose -f infra/docker/docker-compose.yml down -v
docker system prune -a --volumes
docker compose -f infra/docker/docker-compose.yml up --build -d
```
