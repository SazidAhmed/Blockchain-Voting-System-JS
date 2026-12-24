#!/bin/bash

# ==========================================
# Docker Backup Script for Voting System
# ==========================================
# This script backs up MySQL database and blockchain data

set -e

# Docker Compose file (relative to project root). Set COMPOSE_FILE to
# infra/docker/docker-compose.prod.yml to back up the production stack.
COMPOSE_FILE="${COMPOSE_FILE:-infra/docker/docker-compose.yml}"
ENV_FILE=".env"

# Every node keeps its own copy of the chain and its own signing key
NODE_SERVICES="blockchain-node blockchain-node-2 blockchain-node-3 blockchain-node-4"

compose() {
    docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

BACKUP_DIR="./backups"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
BACKUP_NAME="voting_backup_${TIMESTAMP}"

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${BLUE}===========================================${NC}"
echo -e "${BLUE}  Voting System Backup Utility${NC}"
echo -e "${BLUE}===========================================${NC}"
echo ""

# Create backup directory if it doesn't exist
mkdir -p "${BACKUP_DIR}"

# Check if containers are running
echo -e "${YELLOW}Checking if containers are running...${NC}"
if ! compose ps --status running --services | grep -qx mysql; then
    echo -e "${RED}Error: MySQL container is not running!${NC}"
    echo "Please start the services first: docker compose -f $COMPOSE_FILE --env-file $ENV_FILE up -d"
    exit 1
fi

# Backup MySQL databases (voting database and the directory database)
echo -e "${BLUE}Backing up MySQL databases...${NC}"
# Both databases are dumped in one run as root. The root password and the
# database names are read inside the mysql container from its own environment,
# so nothing secret is on a command line or in output.
INSTITUTION_DB=$(compose exec -T mysql printenv INSTITUTION_DB_NAME | tr -d '\r\n')
if [ -z "$INSTITUTION_DB" ]; then
    echo -e "${RED}Error: the mysql container has no INSTITUTION_DB_NAME. Recreate the stack (docker compose ... up -d) and retry.${NC}"
    exit 1
fi
compose exec -T mysql sh -c \
    'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump --single-transaction --no-tablespaces -uroot --databases "$MYSQL_DATABASE" "$INSTITUTION_DB_NAME"' \
    > "${BACKUP_DIR}/${BACKUP_NAME}_mysql.sql"
if ! tail -n 1 "${BACKUP_DIR}/${BACKUP_NAME}_mysql.sql" | grep -q "Dump completed"; then
    echo -e "${RED}Error: MySQL dump is empty or incomplete. Backup aborted.${NC}"
    exit 1
fi
echo -e "${GREEN}✓ MySQL backup saved to: ${BACKUP_DIR}/${BACKUP_NAME}_mysql.sql${NC}"

# Backup blockchain data of every node. The LevelDB files of a running node can
# give an unreadable copy, so each node is stopped, archived and started again,
# one at a time.
echo -e "${BLUE}Backing up blockchain data...${NC}"
echo -e "${YELLOW}Each node is stopped while it is copied. The backend uses node 1 (blockchain-node): voting returns \"try again\" while that one is stopped.${NC}"
RUNNING=$(compose ps --status running --services)
STOPPED_NODE=""
start_stopped_node() {
    if [ -n "$STOPPED_NODE" ]; then
        compose start "$STOPPED_NODE" ||
            echo -e "${RED}Error: ${STOPPED_NODE} is still stopped. Start it: docker compose -f $COMPOSE_FILE --env-file $ENV_FILE start ${STOPPED_NODE}${NC}"
    fi
}
# Also when the archive fails or the script is interrupted
trap start_stopped_node EXIT

NODE_ARCHIVES=""
for svc in $NODE_SERVICES; do
    archive="${BACKUP_NAME}_${svc}.tar.gz"
    # A node that was already stopped is copied and left stopped
    if echo "$RUNNING" | grep -qx "$svc"; then
        STOPPED_NODE="$svc"
        compose stop "$svc"
    fi
    compose run --rm --no-deps -T --entrypoint sh "$svc" -c 'tar czf - /app/data' > "${BACKUP_DIR}/${archive}"
    if [ -n "$STOPPED_NODE" ]; then
        # --wait: healthy again before the next node is stopped
        compose up -d --wait --no-deps --no-recreate "$svc"
        STOPPED_NODE=""
    fi
    if ! tar tzf "${BACKUP_DIR}/${archive}" > /dev/null 2>&1; then
        echo -e "${RED}Error: blockchain archive for ${svc} is unreadable. Backup aborted.${NC}"
        exit 1
    fi
    NODE_ARCHIVES="${NODE_ARCHIVES} ${archive}"
    echo -e "${GREEN}✓ ${svc} data saved to: ${BACKUP_DIR}/${archive}${NC}"
done

# Environment file is intentionally EXCLUDED from backups (H-25) — it contains
# secrets (DB passwords, API keys, JWT secret). Back up it separately via a
# secret manager. Do not copy .env into backup archives.

# Create backup metadata
cat > "${BACKUP_DIR}/${BACKUP_NAME}_metadata.txt" << EOF
Backup Created: $(date)
MySQL Backup: ${BACKUP_NAME}_mysql.sql (databases: voting + ${INSTITUTION_DB})
Compose file: ${COMPOSE_FILE}
Blockchain Backups:${NODE_ARCHIVES}

Docker Compose Version: $(docker compose version --short)
Docker Version: $(docker version --format '{{.Server.Version}}')

Service Versions:
$(compose ps --format '  {{.Service}}: {{.State}}' || echo "  not available")
EOF

echo -e "${GREEN}✓ Metadata saved to: ${BACKUP_DIR}/${BACKUP_NAME}_metadata.txt${NC}"

# Create compressed archive
echo -e "${BLUE}Creating compressed backup archive...${NC}"
cd "${BACKUP_DIR}"
# NODE_ARCHIVES is a space-separated list of file names (no spaces inside)
# shellcheck disable=SC2086
tar czf "${BACKUP_NAME}.tar.gz" \
    "${BACKUP_NAME}_mysql.sql" \
    ${NODE_ARCHIVES} \
    "${BACKUP_NAME}_metadata.txt"

# Remove individual files
# shellcheck disable=SC2086
rm -f "${BACKUP_NAME}_mysql.sql" \
      ${NODE_ARCHIVES} \
      "${BACKUP_NAME}_metadata.txt"

cd ..

BACKUP_SIZE=$(du -h "${BACKUP_DIR}/${BACKUP_NAME}.tar.gz" | cut -f1)

echo ""
echo -e "${GREEN}===========================================${NC}"
echo -e "${GREEN}Backup completed successfully!${NC}"
echo -e "${GREEN}===========================================${NC}"
echo -e "Backup file: ${BACKUP_DIR}/${BACKUP_NAME}.tar.gz"
echo -e "Backup size: ${BACKUP_SIZE}"
echo ""
echo -e "${YELLOW}To restore this backup, run:${NC}"
echo -e "  bash $(dirname "$0")/docker-restore.sh ${BACKUP_DIR}/${BACKUP_NAME}.tar.gz"
echo ""

# List all backups
echo -e "${BLUE}Available backups:${NC}"
ls -lh "${BACKUP_DIR}"/*.tar.gz 2>/dev/null | awk '{print "  " $9 " (" $5 ")"}'
echo ""
