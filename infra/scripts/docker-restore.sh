#!/bin/bash

# ==========================================
# Docker Restore Script for Voting System
# ==========================================
# This script restores MySQL database and blockchain data from backup

set -e

# Docker Compose file (relative to project root). Set COMPOSE_FILE to
# infra/docker/docker-compose.prod.yml to restore the production stack.
COMPOSE_FILE="${COMPOSE_FILE:-infra/docker/docker-compose.yml}"
ENV_FILE=".env"

# Every node keeps its own copy of the chain and its own signing key
NODE_SERVICES="blockchain-node blockchain-node-2 blockchain-node-3 blockchain-node-4"

compose() {
    docker compose -f "$COMPOSE_FILE" --env-file "$ENV_FILE" "$@"
}

# Colors for output
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m' # No Color

echo -e "${BLUE}===========================================${NC}"
echo -e "${BLUE}  Voting System Restore Utility${NC}"
echo -e "${BLUE}===========================================${NC}"
echo ""

# Check if backup file is provided
if [ -z "$1" ]; then
    echo -e "${RED}Error: No backup file specified!${NC}"
    echo ""
    echo "Usage: $0 <backup-file.tar.gz>"
    echo ""
    echo -e "${BLUE}Available backups:${NC}"
    ls -lh ./backups/*.tar.gz 2>/dev/null | awk '{print "  " $9 " (" $5 ")"}'
    exit 1
fi

BACKUP_FILE="$1"

# Check if backup file exists
if [ ! -f "${BACKUP_FILE}" ]; then
    echo -e "${RED}Error: Backup file not found: ${BACKUP_FILE}${NC}"
    exit 1
fi

# Confirm restoration
echo -e "${YELLOW}WARNING: This will restore data from backup and overwrite current data!${NC}"
echo -e "Backup file: ${BACKUP_FILE}"
echo ""
read -p "Are you sure you want to continue? (yes/no): " confirm

if [ "$confirm" != "yes" ]; then
    echo -e "${RED}Restore cancelled.${NC}"
    exit 0
fi

# Create temporary directory for extraction
TEMP_DIR=$(mktemp -d)
echo -e "${BLUE}Extracting backup archive...${NC}"
tar xzf "${BACKUP_FILE}" -C "${TEMP_DIR}"

# Find the backup files
BACKUP_NAME=$(basename "${BACKUP_FILE}" .tar.gz)
MYSQL_BACKUP="${TEMP_DIR}/${BACKUP_NAME}_mysql.sql"
if [ ! -s "${MYSQL_BACKUP}" ]; then
    echo -e "${RED}Error: ${BACKUP_NAME}_mysql.sql is missing or empty in the archive.${NC}"
    rm -rf "${TEMP_DIR}"
    exit 1
fi

# Check if containers are running
echo -e "${YELLOW}Checking if containers are running...${NC}"
if ! compose ps --status running --services | grep -qx mysql; then
    echo -e "${YELLOW}MySQL container is not running. Starting services...${NC}"
    compose up -d mysql
    echo "Waiting for MySQL to be ready..."
    sleep 10
fi

# The database and the chain must be restored together: stop everything that
# writes to either one first.
echo -e "${BLUE}Stopping backend, institution-api and blockchain nodes...${NC}"
# shellcheck disable=SC2086
compose stop backend institution-api $NODE_SERVICES

# Restore MySQL databases as root (password read inside the container's own
# environment). A dump made by this version holds both databases and carries its
# own CREATE DATABASE/USE statements; an older dump of the voting database alone
# has none and is loaded into the voting database.
echo -e "${BLUE}Restoring MySQL databases...${NC}"
if grep -q '^USE `' "${MYSQL_BACKUP}"; then
    compose exec -T mysql sh -c \
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot' \
        < "${MYSQL_BACKUP}"
else
    compose exec -T mysql sh -c \
        'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysql -uroot "$MYSQL_DATABASE"' \
        < "${MYSQL_BACKUP}"
fi
echo -e "${GREEN}✓ MySQL databases restored successfully${NC}"

# Restore blockchain data. A stopped container cannot run commands, so each
# node's volume is filled from a one-off container of the same service.
# A node with no archive (backups made before all nodes were saved) is
# emptied instead, so it copies the restored chain from its peers; otherwise
# it would push its newer chain back over the restored one.
echo -e "${BLUE}Restoring blockchain data...${NC}"
for svc in $NODE_SERVICES; do
    archive="${TEMP_DIR}/${BACKUP_NAME}_${svc}.tar.gz"
    # Backups made by the first version of this script hold node 1 only
    if [ "$svc" = "blockchain-node" ] && [ ! -f "$archive" ]; then
        archive="${TEMP_DIR}/${BACKUP_NAME}_blockchain.tar.gz"
    fi
    if [ -f "$archive" ]; then
        compose run --rm --no-deps -T --entrypoint sh "$svc" \
            -c 'rm -rf /app/data/* && tar xzf - -C /' < "$archive"
        echo -e "${GREEN}✓ ${svc} data restored${NC}"
    else
        compose run --rm --no-deps -T --entrypoint sh "$svc" -c 'rm -rf /app/data/*'
        echo -e "${YELLOW}! No archive for ${svc}: emptied, it will sync from its peers${NC}"
    fi
done

# Cleanup
rm -rf "${TEMP_DIR}"

echo ""
echo -e "${GREEN}===========================================${NC}"
echo -e "${GREEN}Restore completed successfully!${NC}"
echo -e "${GREEN}===========================================${NC}"
echo ""
echo -e "${BLUE}Starting all services...${NC}"
compose up -d

echo ""
echo -e "${GREEN}All services restarted. System is ready!${NC}"
echo ""
