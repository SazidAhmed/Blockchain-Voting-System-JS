#!/bin/bash
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../test-config.sh"

ADMIN_COOKIE=$(mktemp)
VOTER_COOKIE=$(mktemp)
trap 'rm -f "$ADMIN_COOKIE" "$VOTER_COOKIE"' EXIT

echo -e "${BLUE}=== SECURITY SUITE ===${NC}"
echo ""

# Get cookies FIRST (before rate limiting)
ADMIN_LOGIN=$(curl -s -c "$ADMIN_COOKIE" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"$SEED_ADMIN_ID\",\"password\":\"$SEED_ADMIN_PASS\",\"loginType\":\"admin\"}")

EID=$(curl -s -b "$ADMIN_COOKIE" -X GET "$BACKEND_URL/elections" | \
  "$JQ_CMD" -r '.[] | select(.status=="active") | .id' | head -1)
DETAILS=$(curl -s -b "$ADMIN_COOKIE" -X GET "$BACKEND_URL/elections/$EID")
CID=$(echo "$DETAILS" | "$JQ_CMD" -r '.candidates[0].id')
PUBKEY=$(echo "$DETAILS" | "$JQ_CMD" -r '.public_key // empty')

VOTER_LOGIN=$(curl -s -c "$VOTER_COOKIE" -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"TEACH0001\",\"password\":\"$SEED_VOTER_PASS\",\"loginType\":\"voter\"}")

ADMIN_CSRF=$(csrf_token "$ADMIN_COOKIE")
VOTER_CSRF=$(csrf_token "$VOTER_COOKIE")

# S1: Unauthenticated vote
echo -e "\n${BLUE}[S1] Unauthenticated vote${NC}"
S1_CSRF="0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
S1=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BACKEND_URL/elections/$EID/vote" \
  -b "csrf-token=$S1_CSRF" -H "x-csrf-token: $S1_CSRF" \
  -H "Content-Type: application/json" -d "{\"encryptedBallot\":\"AAAAAAAAAAAAAAAAAA\",\"nullifier\":\"$(printf '0%.0s' $(seq 1 64))\",\"signature\":\"AA\",\"publicKey\":\"AA\"}")
check "s1" "No-auth vote: HTTP $S1" [ "$S1" = "401" ]

# S2: Wrong role vote (admin tries to vote)
echo -e "\n${BLUE}[S2] Admin vote attempt${NC}"
PKG_ADMIN=$(build_vote_package "$ADMIN_COOKIE" "$EID" "$CID" "$PUBKEY" "$SEED_ADMIN_ID")
S2_CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ADMIN_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $ADMIN_CSRF" -d "$PKG_ADMIN")
check "s2" "Admin vote refused: HTTP $S2_CODE" [ "$S2_CODE" = "403" ]

# S3: XSS in login
echo -e "\n${BLUE}[S3] XSS attempt${NC}"
S3=$(curl -s -w '\n%{http_code}' -X POST "$BACKEND_URL/users/login" -H "Content-Type: application/json" \
  -d '{"institutionId":"<script>alert(1)</script>","password":"x"}')
check "s3a" "Script tag login refused: HTTP ${S3##*$'\n'}" [ "${S3##*$'\n'}" = "400" ]
case "$S3" in *"<script"*) S3_ECHO=1;; *) S3_ECHO=0;; esac
check "s3b" "Script tag not echoed back" [ "$S3_ECHO" = "0" ]
# Election text is stored as typed; the browser app escapes it on output. The API must
# therefore answer JSON that browsers never sniff as HTML.
S3_HEAD=$(curl -s -D - -o /dev/null -b "$ADMIN_COOKIE" "$BACKEND_URL/elections/$EID" | tr -d '\r' | tr '[:upper:]' '[:lower:]')
case "$S3_HEAD" in *"content-type: application/json"*) S3_JSON=1;; *) S3_JSON=0;; esac
check "s3c" "Election API answers application/json" [ "$S3_JSON" = "1" ]
case "$S3_HEAD" in *"x-content-type-options: nosniff"*) S3_NOSNIFF=1;; *) S3_NOSNIFF=0;; esac
check "s3d" "Election API sends nosniff" [ "$S3_NOSNIFF" = "1" ]

# S5: Nullifier uniqueness (BEFORE rate limit test)
echo -e "\n${BLUE}[S5] Nullifier uniqueness${NC}"
PKG=$(build_vote_package "$VOTER_COOKIE" "$EID" "$CID" "$PUBKEY" TEACH0001)
S5=$(curl -s -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$PKG")
S5_TX=$(echo "$S5" | "$JQ_CMD" -r '.receipt.transactionHash // .transactionHash // empty')
check "s5" "Vote accepted: ${S5_TX:0:20}..." [ -n "$S5_TX" ]
DV=$(curl -s -b "$VOTER_COOKIE" -X POST "$BACKEND_URL/elections/$EID/vote" -H "Content-Type: application/json" -H "x-csrf-token: $VOTER_CSRF" -d "$PKG")
DV_MSG=$(echo "$DV" | "$JQ_CMD" -r '.message // ""' | tr '[:upper:]' '[:lower:]')
case "$DV_MSG" in *already*|*duplicate*|*voted*) DV_PASS=1;; *) DV_PASS=0;; esac
check "s5b" "Nullifier reuse blocked: ${DV_MSG:0:40}" [ "$DV_PASS" = "1" ]

# S4: Repeated logins on one account (login limit is per address + account)
echo -e "\n${BLUE}[S4] Rate limiting${NC}"
R429=0
for i in $(seq 1 40); do
  RC=$(curl -s -o /dev/null -w "%{http_code}" -X POST "$BACKEND_URL/users/login" \
    -H "Content-Type: application/json" -d '{"institutionId":"FAKE","password":"x"}')
  [ "$RC" = "429" ] && { R429=1; break; }
done
check "s4" "Rate limit activates" [ "$R429" = "1" ]

# S6: Key-only routes refuse requests without the x-api-key header
echo -e "\n${BLUE}[S6] Key-only routes without API key${NC}"
NULLIFIER_HEX=$(printf 'a%.0s' $(seq 1 64))
for route in "GET /chain" "GET /node" "GET /node/status" "GET /network/status" \
  "GET /peers" "GET /peers/discovery-status" "GET /elections/1/results" \
  "GET /nullifier/$NULLIFIER_HEX" "GET /security/status" "GET /merkle/stats" \
  "POST /vote" "POST /mine"; do
  method="${route%% *}"; path="${route#* }"
  code=$(curl -s -o /dev/null -w "%{http_code}" -X "$method" "$BLOCKCHAIN_URL$path" \
    -H "Content-Type: application/json" -d '{}' 2>/dev/null || true)
  check "s6" "Node $method ${path:0:30} without key: HTTP $code" [ "$code" = "401" ]
done
for route in "/api/members" "/api/lookup/ANYID01"; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "$INSTITUTION_API_URL$route")
  check "s6" "Institution API GET $route without key: HTTP $code" [ "$code" = "401" ]
done

summary
