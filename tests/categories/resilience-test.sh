#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../test-config.sh"

ADMIN_COOKIE=$(mktemp)
VOTER_COOKIE=$(mktemp)
trap 'rm -f "$ADMIN_COOKIE" "$VOTER_COOKIE"' EXIT

echo -e "${BLUE}=== RESILIENCE TEST ===${NC}"
echo ""

ADMIN_LOGIN=$(curl -s -c "$ADMIN_COOKIE" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"$SEED_ADMIN_ID\",\"password\":\"$SEED_ADMIN_PASS\",\"loginType\":\"admin\"}")

EID=$(curl -s -b "$ADMIN_COOKIE" -X GET "$BACKEND_URL/elections" | \
  "$JQ_CMD" -r '.[] | select(.status=="active") | .id' | head -1)
DETAILS=$(curl -s -b "$ADMIN_COOKIE" -X GET "$BACKEND_URL/elections/$EID")
CID=$(echo "$DETAILS" | "$JQ_CMD" -r '.candidates[0].id')
PUBKEY=$(echo "$DETAILS" | "$JQ_CMD" -r '.public_key // empty')

VOTER_LOGIN=$(curl -s -c "$VOTER_COOKIE" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"STU00004\",\"password\":\"$SEED_VOTER_PASS\",\"loginType\":\"voter\"}")

VOTER_CSRF=$(csrf_token "$VOTER_COOKIE")

NODE1_PORT="${BLOCKCHAIN_PORTS[0]}"

# R1: Reboot blockchain node 1
echo -e "\n${BLUE}[R1] Node restart${NC}"
H_BEFORE=$(node_height "$NODE1_PORT")
BLOCKCHAIN_CONTAINER=$(cd "$PROJECT_DIR" && docker compose -f "$COMPOSE_FILE" ps -q blockchain-node 2>/dev/null || echo "")
check "r1a" "Node container found" [ -n "$BLOCKCHAIN_CONTAINER" ]
[ -n "$BLOCKCHAIN_CONTAINER" ] && docker restart "$BLOCKCHAIN_CONTAINER" >/dev/null
R1=000
for i in $(seq 1 20); do
  R1=$(curl -s -o /dev/null -w "%{http_code}" -H "x-api-key: $BLOCKCHAIN_API_KEY" "http://localhost:$NODE1_PORT/health" 2>/dev/null || true)
  [ "$R1" = "200" ] && break
  sleep 1
done
check "r1b" "Node $NODE1_PORT after restart: HTTP $R1" [ "$R1" = "200" ]
H_AFTER=$(node_height "$NODE1_PORT")
check "r1c" "Chain kept across restart ($H_BEFORE → $H_AFTER blocks)" [ "$H_BEFORE" -ge 1 -a "$H_AFTER" -ge "$H_BEFORE" ]

# R2: Vote after node restart
echo -e "\n${BLUE}[R2] Vote after restart${NC}"
PKG=$(build_vote_package "$VOTER_COOKIE" "$EID" "$CID" "$PUBKEY" STU00004)
R2=$(curl -s -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$PKG")
R2_TX=$(echo "$R2" | "$JQ_CMD" -r '.receipt.transactionHash // .transactionHash // empty')
check "r2" "Vote post-restart: ${R2_TX:0:20}..." [ -n "$R2_TX" ]

# R3: The vote cast after the restart reaches every node
echo -e "\n${BLUE}[R3] Sync check${NC}"
for port in "${BLOCKCHAIN_PORTS[@]}"; do
  check "r3-n$port" "Node $port holds the vote" node_has_vote "$port" "$EID" "$R2_TX"
done
check "r3-tip" "All nodes have the same newest block" nodes_agree node_tip

# R4: Backend restart
echo -e "\n${BLUE}[R4] Backend restart${NC}"
BACKEND_CONTAINER=$(cd "$PROJECT_DIR" && docker compose -f "$COMPOSE_FILE" ps -q backend 2>/dev/null || echo "")
check "r4a" "Backend container found" [ -n "$BACKEND_CONTAINER" ]
[ -n "$BACKEND_CONTAINER" ] && docker restart "$BACKEND_CONTAINER" >/dev/null
# The container runs migrations before listening: poll instead of sleeping
R4=000
for i in $(seq 1 60); do
  R4=$(curl -s -o /dev/null -w "%{http_code}" "$BACKEND_HOST/health" 2>/dev/null || true)
  [ "$R4" = "200" ] && break
  sleep 1
done
check "r4b" "Backend after restart: HTTP $R4" [ "$R4" = "200" ]

summary
