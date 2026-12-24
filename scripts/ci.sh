#!/usr/bin/env bash
# scripts/ci.sh
# Single source of truth for CI. Runs locally AND in GitHub Actions.
# Usage: bash scripts/ci.sh
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/.."
COMPOSE_FILE="infra/docker/docker-compose.yml"
ERRORS=0

run_step() {
  local label="$1"
  shift
  echo -e "${YELLOW}▸ $label${NC}"
  if "$@"; then
    echo -e "${GREEN}  ✓ $label passed${NC}"
  else
    echo -e "${RED}  ✗ $label failed${NC}"
    ERRORS=$((ERRORS + 1))
  fi
  echo ""
}

echo "============================================"
echo " Blockchain Voting System — CI"
echo "============================================"
echo ""

# --- Phase 1: Static checks ---
echo -e "${YELLOW}Phase 1: Static Checks${NC}"
run_step "Secrets scan"       bash "$SCRIPT_DIR/check-secrets.sh"
run_step "JS syntax"          bash "$SCRIPT_DIR/check-syntax.sh"
run_step "Branch name"        bash "$SCRIPT_DIR/check-branch-name.sh"
run_step ".env.example"       bash "$SCRIPT_DIR/check-env-example.sh"

unit_tests() {
  # The node tests need LevelDB and the backend tests its packages; nothing here needs Docker
  (cd services/blockchain-node && npm ci --no-audit --no-fund >/dev/null) &&
    (cd services/backend && npm ci --no-audit --no-fund >/dev/null) &&
    node --test "tests/unit/*.test.js"
}
run_step "Unit tests"         unit_tests

# ── Phase 2: Docker build ──
echo -e "${YELLOW}Phase 2: Docker Build${NC}"
if [ ! -f "$COMPOSE_FILE" ]; then
  echo -e "${RED}✗ Compose file not found: $COMPOSE_FILE${NC}"
  exit 1
fi

# Build with a throwaway env file: the backend and the nodes refuse the
# placeholder secrets in .env.example, and your own .env is never touched.
CI_ENV="$(mktemp)"
TEST_COMPOSE_FILE="infra/docker/docker-compose.test.yml"
PROD_COMPOSE_FILE="infra/docker/docker-compose.prod.yml"
cleanup() {
  rm -f "$CI_ENV"
  # Logs first: down -v removes the containers
  if [ "$ERRORS" -gt 0 ]; then
    docker compose -f "$TEST_COMPOSE_FILE" logs --tail=200 2>&1 || true
  fi
  # Test stack only: its volumes are separate from the development stack
  docker compose -f "$TEST_COMPOSE_FILE" down -v >/dev/null 2>&1 || true
}
trap cleanup EXIT
cp .env.example "$CI_ENV"
run_step "Generate secrets" bash infra/scripts/generate-secrets.sh "$CI_ENV"
# -p: otherwise these builds replace the images of the dev and prod stacks
run_step "Docker build" docker compose -p voting-ci -f "$COMPOSE_FILE" --env-file "$CI_ENV" build
run_step "Prod compose config" docker compose -f "$PROD_COMPOSE_FILE" --env-file "$CI_ENV" config -q
run_step "Prod Docker build" docker compose -p voting-ci -f "$PROD_COMPOSE_FILE" --env-file "$CI_ENV" build

# ── Phase 3: Integration tests ──
# Runs every category against the isolated test stack (own ports and volumes).
echo -e "${YELLOW}Phase 3: Integration Tests${NC}"
run_step "Integration tests" bash tests/run-tests.sh all
echo ""

# ── Summary ──
echo "============================================"
if [ "$ERRORS" -gt 0 ]; then
  echo -e "${RED}✗ $ERRORS check(s) failed.${NC}"
  exit 1
else
  echo -e "${GREEN}✓ All CI checks passed.${NC}"
fi
