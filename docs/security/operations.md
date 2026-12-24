# Security Operations Playbook

Run the commands from the project root. The stack is defined in `infra/docker/docker-compose.yml` (production: `infra/docker/docker-compose.prod.yml`); all commands below name that file. Four blockchain nodes run as the services `blockchain-node` (node 1, host port 3001), `blockchain-node-2` (3002), `blockchain-node-3` (3003) and `blockchain-node-4` (3004). Ports come from `.env`.

Node endpoints other than `/health` need the shared key. Load it once per shell:

```bash
export BLOCKCHAIN_API_KEY=$(grep '^BLOCKCHAIN_API_KEY=' .env | cut -d= -f2-)
```

## Incident Response

### Classification

| Severity | Response Time | Examples                                                              |
| -------- | ------------- | --------------------------------------------------------------------- |
| CRITICAL | Immediate     | All nodes down, consensus lost, double-vote detected, data corruption |
| HIGH     | 5 minutes     | Single node down, faulty node, backup failure                         |
| MEDIUM   | 30 minutes    | Unhealthy peers, slow performance, low disk space                     |
| LOW      | Track         | Info-level errors, performance degradation                            |

### Response Procedure

1. **Alert Receipt**: Alertmanager or Grafana (monitoring stack), container status, log files, or the health check.
2. **Classification**: Check the stack with `docker compose -f infra/docker/docker-compose.yml --env-file .env ps` and the alert rules in the [Alert Conditions](#alert-conditions) table.
3. **Investigation**: Gather logs, document details, escalate if needed.
4. **Mitigation**: Apply fix, document actions, monitor resolution.
5. **Root Cause Analysis**: Identify underlying cause, update procedures.

### Node Down

```bash
docker compose -f infra/docker/docker-compose.yml --env-file .env ps
docker compose -f infra/docker/docker-compose.yml --env-file .env restart blockchain-node-2
sleep 5
curl -s http://localhost:3002/health
# Expected: {"status":"ok","nodeId":"blockchain-node-2","timestamp":...}
```

Replace `blockchain-node-2` and port 3002 with the node that is down.

Node 1 with a lost data volume: set `BLOCKCHAIN_NODE1_PRIVATE_KEY` in `.env` (the same key as before), start the node again, and it copies the ledger back from the other nodes. Without that key, node 1 gets a new identity and its old blocks are refused.

Nodes 2 to 4 have no key variable in the compose file. If their volume is lost they come back with a new identity that the other nodes refuse, so restore their data from a backup instead (see [Backup and Restore](#backup-and-restore)).

If restart fails: check the logs (`docker compose -f infra/docker/docker-compose.yml --env-file .env logs --tail=50 blockchain-node-2`), check disk and memory, and restore from backup if the data is damaged.

### Consensus Lost

```bash
for port in 3001 3002 3003 3004; do
  height=$(curl -s -H "x-api-key: $BLOCKCHAIN_API_KEY" "http://localhost:$port/chain?last=1" | jq '.length')
  echo "Node on port $port: height $height"
done
curl -s http://localhost:3000/api/blockchain/network-status | jq '{consensusStatus, healthyNodes, unhealthyNodes, chainHeight}'
```

- Network partition: wait for the cut-off nodes to reconnect. Peers retry their links on their own, and a node adopts a peer's chain only if that chain is longer, fully valid and keeps every vote it already holds.
- All diverged: stop voting, then find the node with the longest valid chain (the highest height above). The others catch up from it on their own. Do not delete a volume unless it is damaged beyond repair.
- Voting depends on node 1: the backend sends votes to `BLOCKCHAIN_NODE_URL` (node 1). If node 1 is down, voting stops until it is back.

### Faulty or Malicious Node

There is no quarantine. Every node checks every block and vote it receives and refuses the invalid ones, so a faulty node cannot add, change or drop votes. To find the node that sends bad data, look for rejections in the logs:

```bash
docker compose -f infra/docker/docker-compose.yml --env-file .env logs --since 1h \
  blockchain-node blockchain-node-2 blockchain-node-3 blockchain-node-4 \
  | grep -i "Rejected\|SECURITY"
```

Once the node is identified, stop it while the cause is investigated:

```bash
docker compose -f infra/docker/docker-compose.yml --env-file .env stop blockchain-node-3
```

Other nodes keep the chain they already validated. Start the node again after the cause is fixed; it catches up from its peers.

### Unhealthy Peer Alert

`BlockchainUnhealthyPeers` fires when a node has unhealthy peers for 5 minutes:

```bash
curl -s -H "x-api-key: $BLOCKCHAIN_API_KEY" http://localhost:3001/peers \
  | jq '.peers[] | {nodeId, status: .health.status, reason: .health.unhealthyReason}'
```

A peer marked unhealthy becomes healthy again on its own once it answers a heartbeat (checked every 30 seconds). If a peer stays unhealthy, check that its container is running and that its logs show no `Connection error`. A peer with a different `BLOCKCHAIN_API_KEY` is refused at the handshake.

### Restore from Backup

```bash
bash infra/scripts/docker-restore.sh backups/voting_backup_YYYYMMDD_HHMMSS.tar.gz
bash infra/scripts/docker-health-check.sh
```

Run the restore with the backup file you need; without an argument the script lists the archives in `./backups/`. It asks for confirmation, stops the backend and the nodes, restores the database and the node data, and starts the stack again.

## Key Rotation

### JWT Secret

Generate new secret and update `.env`:

```bash
openssl rand -hex 64
```

Update `JWT_SECRET` in `.env` at project root, then restart the backend:

```bash
docker compose -f infra/docker/docker-compose.yml --env-file .env up -d backend
```

Existing tokens are invalidated.

### Voter Signing Keys

The browser creates the voter's signing key pair at registration. The private key is encrypted with the account password and stored in the browser's IndexedDB. The server stores only the public key (`users.public_key`).

On a new device, or after the browser's storage is cleared, the voter must replace the key. The backend emails a code (`POST /api/users/me/signing-key/code`), and the voter then sends `PUT /api/users/me/signing-key` with the password, the code and the new public key. The nullifier is derived from the user ID, so a replaced key cannot be used to vote twice.

### Database Credentials

Change the password for the MySQL user inside MySQL (`ALTER USER`), set the same value in `MYSQL_PASSWORD` in `.env`, then restart the backend:

```bash
docker compose -f infra/docker/docker-compose.yml --env-file .env up -d backend
```

The compose file passes `MYSQL_USER` and `MYSQL_PASSWORD` to the backend as `DB_USER` and `DB_PASSWORD`.

## Rate Limiting Configuration

Limits are enforced by the backend (`services/backend/middleware/rateLimiter.js`). They are counted in memory by the backend process, so they reset when it restarts.

| Limit                                                    | Max                                                         | Window     | Counted per                  |
| -------------------------------------------------------- | ----------------------------------------------------------- | ---------- | ---------------------------- |
| Sign-in (failed attempts only)                           | 30                                                          | 15 minutes | account and address          |
| Sign-in and registration from one address                | 6,000 (`RATE_LIMIT_AUTH_IP_MAX`)                            | 15 minutes | address                      |
| Registration and email codes (`send-otp`, `verify-otp`)  | 5                                                           | 15 minutes | account and address          |
| New-device signing key codes and replacement             | 10                                                          | 15 minutes | user                         |
| Password change (failed attempts only)                   | 10                                                          | 15 minutes | user                         |
| Password reset codes                                     | 5                                                           | 15 minutes | account, from any address    |
| Password reset attempts                                  | 10                                                          | 15 minutes | account, from any address    |
| Vote submission                                          | 10 (`RATE_LIMIT_VOTE_MAX`)                                  | 1 hour     | user                         |
| Directory lookup                                         | 6,000 (`RATE_LIMIT_LOOKUP_MAX`)                             | 15 minutes | address                      |
| All API requests                                         | 100,000 (`RATE_LIMIT_GENERAL_MAX`)                          | 15 minutes | address                      |

A campus shares one public address, so the per-address limits are high. The per-account limits do the real throttling. Tune the environment variables in `.env` (see `.env.example`) and restart the backend.

## Monitoring Alerts

### Health Checks

```bash
bash infra/scripts/docker-health-check.sh
curl -s http://localhost:3000/api/blockchain/network-status | jq '{consensusStatus, unhealthyNodes}'
# Expected: "consensusStatus": "active", "unhealthyNodes": 0
```

The health check covers the containers, the backend API, the frontend, the admin panel, phpMyAdmin and MySQL. Each node reports its own health at `/health` (see the node commands above).

### Alert Conditions

These are the rules in `infra/alerts/voting-system-alerts.yml`:

| Alert                     | Fires when                                  | Action                                          |
| ------------------------- | ------------------------------------------- | ----------------------------------------------- |
| ServiceDown, MySQLDown    | target down for 1 minute                    | Check the container, see Node Down              |
| BlockchainNodeDown        | a blockchain node is down for 1 minute      | Node Down procedure                             |
| BlockchainHeightMismatch  | nodes differ by more than 2 blocks for 5 min | Consensus Lost procedure                       |
| BlockchainUnhealthyPeers  | unhealthy peers for 5 minutes               | Unhealthy Peer Alert procedure                  |
| VotesStuckInPool          | votes wait in a node's pool for 10 minutes  | Check backend and node logs for failed `/mine`  |
| DiskSpaceLow              | less than 10% free on `/` for 5 minutes     | Clean logs, archive backups                     |
| HighCPUUsage, HighMemoryUsage | CPU above 80% or memory above 85% for 5 minutes | Check the container, restart if it is stuck |
| ContainerRestarting       | more than 2 restarts in 15 minutes          | Check the container logs                        |
| MySQLConnectionsHigh, MySQLSlowQueries | connections above 100 or slow queries | Check database load                          |

### Log Analysis

```bash
# Warnings and errors in the last 24 hours (all services)
docker compose -f infra/docker/docker-compose.yml --env-file .env logs --since 24h | grep -i "warning\|error\|critical"

# Audit integrity failures
# Admin panel → Audit Logs → Verify, or:
# POST /api/elections/admin/verify-audit-integrity/:logId (admin session + CSRF token)
```

## Daily Operations

### Morning Checklist

1. `docker compose -f infra/docker/docker-compose.yml --env-file .env ps` — all containers up
2. `bash infra/scripts/docker-health-check.sh` — all checks pass
3. `curl -s http://localhost:3000/api/blockchain/network-status | jq '{consensusStatus, unhealthyNodes}'` — consensus active, no unhealthy peers
4. `ls -lah backups/` — daily backup present
5. Review overnight logs for warnings/errors

### Weekly Maintenance

- Review `admin_audit_logs` for unauthorized attempts
- Check `admin_security_logs` for HIGH/CRITICAL events
- Verify audit hash integrity
- Run full health check
- Clean logs older than 7 days

### Monthly Maintenance

- Full disaster recovery drill
- Software updates (if available)
- Backup integrity verification
- Capacity planning review (DB size, log growth, backup size)

## Backup and Restore

### Schedule

- Automatic: not scheduled by this repo. Add a cron job on the host that runs
  the backup command below (suggested: every 6 hours during an election)
- Manual: on demand before changes
- Retention: suggested 30 days rolling (the script does not delete old files)
- Location: `./backups/` (git-ignored)

### Commands

Run from the project root, with the stack running:

```bash
# Backup: one MySQL dump of both databases (voting and directory) + the data of all four blockchain nodes
bash infra/scripts/docker-backup.sh

# Restore (asks for confirmation)
bash infra/scripts/docker-restore.sh backups/voting_backup_YYYYMMDD_HHMMSS.tar.gz

# Back up the production stack
COMPOSE_FILE=infra/docker/docker-compose.prod.yml bash infra/scripts/docker-backup.sh
```

Backups made before the directory database was included still restore.

What the scripts do:

- One `mysqldump` as root inside the MySQL container covers both the voting
  and the directory database (`COMPOSE_FILE` selects the stack to back up).
- Database credentials are read inside the MySQL container; nothing is parsed
  from `.env` and no password appears on a command line.
- Each node is stopped while its data is copied (a copy of a running LevelDB
  can be unreadable), then started again, also when the copy fails. Only one
  node is down at a time. The backend uses node 1 (`blockchain-node`): voting
  returns "try again" while it is stopped, so back up outside busy hours.
- Backup stops with an error if the dump is incomplete or a node archive is
  unreadable.
- Restore stops the backend and all nodes, restores the database, refills each
  node's volume, then starts everything. A node with no archive in the backup
  is emptied so that it copies the restored chain from its peers.
- `.env` is not part of the backup. Keep it (above all
  `TALLY_KEY_ENCRYPTION_KEY`, `NULLIFIER_SECRET` and the vote-authority keys)
  in a secret manager: without it the restored data cannot be used.

### Recovery Time

Estimates, not measured:

| Scenario                        | Estimated Time |
| ------------------------------- | -------------- |
| Single node restart + sync      | <2 minutes     |
| Single node restore from backup | 5-10 minutes   |
| Full system disaster recovery   | 15-20 minutes  |

## Credential Management

- Secrets stored in `.env` files (gitignored).
- `JWT_SECRET`, `MYSQL_PASSWORD`, encryption keys never committed.
- Production secrets are passed to the containers as environment variables from `.env`; the compose files do not use Docker secrets.
- Default credentials in `.env.example` for local dev only — rotate for production.

## Escalation

| Level | Role            | Escalate When                                           |
| ----- | --------------- | ------------------------------------------------------- |
| 1     | Operator        | Routine ops, resolve common issues                      |
| 2     | Senior Operator | Issue not resolved in 15 min, needs data analysis       |
| 3     | Engineering     | Bug suspected, code modification needed                 |
| 4     | Executive       | System down >30 min, data corruption, election affected |
