#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../test-config.sh"

ADMIN_COOKIE=$(mktemp)
VOTER_COOKIE=$(mktemp)
trap 'rm -f "$ADMIN_COOKIE" "$VOTER_COOKIE"' EXIT

echo -e "${BLUE}=== ATTACK TEST ===${NC}"
echo ""

# Get cookies FIRST (before any rate limiting)
ADMIN_LOGIN=$(curl -s -c "$ADMIN_COOKIE" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"$SEED_ADMIN_ID\",\"password\":\"$SEED_ADMIN_PASS\",\"loginType\":\"admin\"}")

EID=$(curl -s -b "$ADMIN_COOKIE" -X GET "$BACKEND_URL/elections" | \
  "$JQ_CMD" -r '.[] | select(.status=="active") | .id' | head -1)

DETAILS=$(curl -s -b "$ADMIN_COOKIE" -X GET "$BACKEND_URL/elections/$EID")
CID=$(echo "$DETAILS" | "$JQ_CMD" -r '.candidates[0].id')
PUBKEY=$(echo "$DETAILS" | "$JQ_CMD" -r '.public_key // empty')

VOTER_LOGIN=$(curl -s -c "$VOTER_COOKIE" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"STU00003\",\"password\":\"$SEED_VOTER_PASS\",\"loginType\":\"voter\"}")

VOTER_CSRF=$(csrf_token "$VOTER_COOKIE")

# A1: Tampered ballot (bad signature)
echo -e "\n${BLUE}[A1] Tampered ballot${NC}"
PKG=$(build_vote_package "$VOTER_COOKIE" "$EID" "$CID" "$PUBKEY" STU00003)
BAD_PKG=$(echo "$PKG" | "$JQ_CMD" '.signature = "'"$(printf 'AA%.0s' $(seq 1 48))"'"')
A1=$(curl -s -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$BAD_PKG")
A1_MSG=$(echo "$A1" | "$JQ_CMD" -r '.message // ""' | tr '[:upper:]' '[:lower:]')
check "a1" "Tampered signature blocked: ${A1_MSG:0:40}" [ "$A1_MSG" = "invalid vote signature" ]

# A2: Replay attack (same package submitted twice)
echo -e "\n${BLUE}[A2] Replay attack${NC}"
A2_FIRST=$(curl -s -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$PKG")
check "a2a" "Genuine vote accepted first" [ -n "$(echo "$A2_FIRST" | "$JQ_CMD" -r '.receipt.transactionHash // empty')" ]
A2=$(curl -s -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$PKG")
A2_MSG=$(echo "$A2" | "$JQ_CMD" -r '.message // ""' | tr '[:upper:]' '[:lower:]')
case "$A2_MSG" in *already*|*duplicate*|*voted*) A2_PASS=1;; *) A2_PASS=0;; esac
check "a2b" "Replay blocked: ${A2_MSG:0:40}" [ "$A2_PASS" = "1" ]

# A3: SQL injection in login
echo -e "\n${BLUE}[A3] SQL injection${NC}"
A3=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d '{"institutionId":"ADMIN001","password":"'\'' OR 1=1 --"}')
check "a3" "SQLi login refused: HTTP $A3" [ "$A3" = "400" ]

# A4: No-auth access to admin endpoints
echo -e "\n${BLUE}[A4] No-auth admin${NC}"
# A valid CSRF pair (cookie + header) gets past the CSRF check, so only authentication can answer
CSRF_PAIR="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
A4=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BACKEND_URL/elections" \
  -b "csrf-token=$CSRF_PAIR" -H "x-csrf-token: $CSRF_PAIR" \
  -H "Content-Type: application/json" \
  -d '{"title":"hack","description":"x","startDate":"2025-01-01 00:00:00","endDate":"2025-12-31 23:59:59","candidates":[{"name":"x","description":"x"}]}')
check "a4" "No-auth create election: HTTP $A4" [ "$A4" = "401" ]

# A6: JWT tampering (protected endpoint)
echo -e "\n${BLUE}[A6] JWT tampering${NC}"
A6=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BACKEND_URL/elections" \
  -b "csrf-token=$CSRF_PAIR; admin_token=eyJhbGciOiJIUzI1NiJ9.fake.tampered" -H "x-csrf-token: $CSRF_PAIR" \
  -H "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.fake.tampered" \
  -H "Content-Type: application/json" \
  -d '{"title":"x","description":"x","startDate":"2025-01-01 00:00:00","endDate":"2025-12-31 23:59:59","candidates":[]}')
check "a6" "Bad JWT: HTTP $A6" [ "$A6" = "401" ]

# A7: Large payload
echo -e "\n${BLUE}[A7] Large payload${NC}"
PKG2=$(build_vote_package "$VOTER_COOKIE" "$EID" "$CID" "$PUBKEY" STU00003)
LARGE_PKG=$(echo "$PKG2" | "$JQ_CMD" ".signature = \"$(printf 'A%.0s' $(seq 1 50000))\"")
A7=$(curl -s -o /dev/null -w "%{http_code}" -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" \
  -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$LARGE_PKG")
check "a7" "Large payload refused: HTTP $A7" [ "$A7" = "400" ]

# A8: Invalid election ID
echo -e "\n${BLUE}[A8] Invalid election ID${NC}"
PKG3=$(build_vote_package "$VOTER_COOKIE" "999999" "$CID" "$PUBKEY" STU00003)
A8=$(curl -s -o /dev/null -w "%{http_code}" -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/999999/vote" \
  -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$PKG3")
check "a8" "Unknown election: HTTP $A8" [ "$A8" = "404" ]

# A5: Rate limiting (LAST — poisons the IP for subsequent requests)
echo -e "\n${BLUE}[A5] Rate limiting${NC}"
R429=0
for i in $(seq 1 40); do
  RC=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BACKEND_URL/users/login" \
    -H "Content-Type: application/json" -d '{"institutionId":"FAKE","password":"x"}')
  [ "$RC" = "429" ] && { R429=1; break; }
done
check "a5" "Rate limit hit (429)" [ "$R429" = "1" ]

summary
