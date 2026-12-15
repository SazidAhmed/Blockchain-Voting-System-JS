#!/bin/bash
# Comprehensive test data seed for test Docker stack.
set -e
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/../../tests/test-config.sh"
source "$SCRIPT_DIR/seed-test-expected-values.sh"

# Test stack only (names, ports and credentials come from tests/test-config.sh
# and infra/docker/docker-compose.test.yml); never the development stack.
BACKEND_CONTAINER="voting-test-backend"
MYSQL_CONTAINER="voting-test-mysql"

echo -e "${BLUE}=== Test Data Seeder (Comprehensive) ===${NC}\n"

# Check backend
HEALTH=$(curl -s -o /dev/null -w "%{http_code}" "$BACKEND_HOST/health" 2>/dev/null || echo "000")
if [ "$HEALTH" != "200" ]; then echo -e "${RED}Test backend unreachable at $BACKEND_HOST${NC}"; exit 1; fi

# 1. Login as admin
echo -e "${BLUE}→ Login as admin${NC}"
ADMIN_COOKIE=$(mktemp)
trap 'rm -f "$ADMIN_COOKIE"' EXIT
ADMIN_LOGIN=$(curl -s -c "$ADMIN_COOKIE" -X POST "$BACKEND_URL/users/login" \
  -H "Content-Type: application/json" \
  -d "{\"institutionId\":\"$SEED_ADMIN_ID\",\"password\":\"$SEED_ADMIN_PASS\",\"loginType\":\"admin\"}")
if [ -z "$(echo "$ADMIN_LOGIN" | "$JQ_CMD" -r '.user.id // empty' 2>/dev/null)" ]; then
  echo -e "${RED}Admin login failed. Run seed.js first.${NC}"
  echo "  docker compose -f infra/docker/docker-compose.test.yml exec backend node scripts/seed.js"
  exit 1
fi
echo -e "${GREEN}✓ Admin authenticated${NC}"
CSRF=$(awk '$6 == "csrf-token" {print $7}' "$ADMIN_COOKIE" | tail -1)

# 2. Create 3 elections (past, active, future) with candidates inline
echo -e "\n${BLUE}→ Creating elections...${NC}"

mkdir -p /tmp/voting-test-seed

# Dates relative to now ("UTC datetime N days from today") so the suite does not expire
days_from_now() {
  node -e "console.log(new Date(Date.now() + $1 * 864e5).toISOString().slice(0, 19).replace('T', ' '))"
}

for election_info in \
  "Past Election|Historical election|$(days_from_now -730)|$(days_from_now -365)|past" \
  "Active Election|Currently open election|$(days_from_now -30)|$(days_from_now 3650)|active" \
  "Future Election|Upcoming election|$(days_from_now 365)|$(days_from_now 545)|future"; do

  IFS='|' read -r title desc start end status <<< "$election_info"
  CANDIDATES_JSON="["
  for i in 1 2 3 4 5; do
    [ "$i" -gt 1 ] && CANDIDATES_JSON+=","
    CANDIDATES_JSON+="{\"name\":\"Candidate ${title:0:1}-$i\",\"description\":\"${title} candidate $i\"}"
  done
  CANDIDATES_JSON+="]"

  RESP=$(curl -s -X POST "$BACKEND_URL/elections" \
    -b "$ADMIN_COOKIE" \
    -H "Content-Type: application/json" \
    -H "x-csrf-token: $CSRF" \
    -d "{\"title\":\"$title\",\"description\":\"$desc\",\"startDate\":\"$start\",\"endDate\":\"$end\",\"candidates\":$CANDIDATES_JSON}")
  EID=$(echo "$RESP" | "$JQ_CMD" -r '.id // .electionId // empty' 2>/dev/null)
  if [ -n "$EID" ]; then
    echo -e "${GREEN}✓ $title (ID: $EID)${NC}"
    # Activate if needed
    if [ "$status" = "active" ]; then
      curl -s -X PATCH "$BACKEND_URL/elections/$EID/status" \
        -b "$ADMIN_COOKIE" \
        -H "Content-Type: application/json" \
        -H "x-csrf-token: $CSRF" \
        -d '{"status":"active"}' > /dev/null
      echo "  → Activated"
    fi
    echo "$EID" > "/tmp/voting-test-seed/${status}_election_id"
  else
    echo -e "${YELLOW}⚠ $title: $(echo "$RESP" | "$JQ_CMD" -r '.message // "unknown"' 2>/dev/null)${NC}"
  fi
done

ACTIVE_EID=$(cat /tmp/voting-test-seed/active_election_id 2>/dev/null || echo "")

# 3. Create test voter users directly in MySQL (bypass OTP)
echo -e "\n${BLUE}→ Creating test voter users...${NC}"

VOTER_HASH=$(docker exec "$BACKEND_CONTAINER" node -e "console.log(require('bcrypt').hashSync('$SEED_VOTER_PASS', 10))" 2>/dev/null || echo "")

# TEST-ONLY deterministic signing keys (tests/helpers/test-voter-keys.js).
# Votes must be signed with the registered key, so the seeded public key has
# to match the key the vote-package helper signs with.
VOTE_HELPER="$SCRIPT_DIR/../../tests/helpers/vote-package.js"
test_pubkey() {
  node "$VOTE_HELPER" --public-key "$1" 2>/dev/null || echo "missing-test-key-$1"
}

if [ -n "$VOTER_HASH" ] && [ -n "$MYSQL_CONTAINER" ]; then
  # Create multiple voters from institution seed data
  echo "  Inserting into database: $MYSQL_DATABASE"
  docker exec "$MYSQL_CONTAINER" mysql -u root -p"$MYSQL_ROOT_PASSWORD" "$MYSQL_DATABASE" \
    -N -e "INSERT INTO users (institution_id, username, password, role, email, public_key, registration_status) VALUES
      ('STU00001','Student One','$VOTER_HASH','student','voter1@university.edu','$(test_pubkey STU00001)','verified'),
      ('STU00002','Student Two','$VOTER_HASH','student','voter2@university.edu','$(test_pubkey STU00002)','verified'),
      ('STU00003','Student Three','$VOTER_HASH','student','voter3@university.edu','$(test_pubkey STU00003)','verified'),
      ('STU00004','Student Four','$VOTER_HASH','student','voter4@university.edu','$(test_pubkey STU00004)','verified'),
      ('STU00005','Student Five','$VOTER_HASH','student','voter5@university.edu','$(test_pubkey STU00005)','verified'),
      ('TEACH0001','Teacher One','$VOTER_HASH','teacher','teacher1@university.edu','$(test_pubkey TEACH0001)','verified')
    ON DUPLICATE KEY UPDATE public_key = VALUES(public_key);"
  echo -e "${GREEN}✓ Test voters seeded (STU00001-STU00005, TEACH0001) with pass: $SEED_VOTER_PASS${NC}"
else
  echo -e "${YELLOW}⚠ Could not generate password hash or find containers (Backend: $BACKEND_CONTAINER, MySQL: $MYSQL_CONTAINER)${NC}"
fi

echo -e "\n${GREEN}========================================${NC}"
echo -e "${GREEN}Seed complete!${NC}"
echo -e "${GREEN}========================================${NC}"
echo "Admin:  $SEED_ADMIN_ID / $SEED_ADMIN_PASS"
echo "Voter:  STU00001 / $SEED_VOTER_PASS"
echo "Active election ID: ${ACTIVE_EID:-check manually}"
