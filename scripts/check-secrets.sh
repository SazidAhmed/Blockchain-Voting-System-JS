#!/usr/bin/env bash
# scripts/check-secrets.sh
# Scans code for accidentally committed secrets.
# Matches actual secret values, not comments or documentation.
# Run: bash scripts/check-secrets.sh
set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
NC='\033[0m'

FOUND=0

check_pattern() {
  local file="$1"
  local pattern="$2"
  local label="$3"
  local ignore="${4:-}"
  local status=0

  # -e: a pattern may start with "-". Status 1 is "no match", above that an error
  MATCHES=$(grep -niE -e "$pattern" -- "$file") || status=$?
  if [ "$status" -gt 1 ]; then
    echo -e "${RED}grep failed${NC} on $file ($label)"
    exit 2
  fi
  if [ -z "$MATCHES" ]; then
    return
  fi

  REAL_HITS=""
  while IFS= read -r line; do
    CONTENT=$(echo "$line" | sed 's/^[0-9]*://')
    [[ "$CONTENT" =~ ^[[:space:]]*(//|#|/\*|\*|\*\*) ]] && continue
    [[ "$CONTENT" =~ console\.(log|warn|error|info) ]] && continue
    [ -n "$ignore" ] && echo "$CONTENT" | grep -qiE -e "$ignore" && continue
    REAL_HITS="${REAL_HITS}${line}\n"
  done <<< "$MATCHES"

  if [ -n "$REAL_HITS" ]; then
    echo -e "${RED}⚠ SECRET FOUND${NC} in $file ($label)"
    # Line numbers only: this output also goes to CI logs
    echo -e "$REAL_HITS" | sed -n 's/^\([0-9][0-9]*\):.*/    line \1/p' | head -3
    FOUND=1
  fi
}

# Unquoted values, only looked for in env and YAML files (in code they are
# variable names). Values starting with $ { < * & are references or templates.
UNQUOTED="^[[:space:]]*(-[[:space:]]+)?(export[[:space:]]+)?[A-Za-z0-9_.-]*(password|passwd|secret|api_?key|private_?key|encryption_key|token)[[:space:]]*[:=][[:space:]]*[^][[:space:]\"'\$<{}*&|>][^[:space:]]{7,}([[:space:]]+#.*)?[[:space:]]*\$"
PLACEHOLDER="[:=][[:space:]]*(change[-_]?(me|this)|your[-_]|example|placeholder|dummy|redacted|x{8})"

echo "Checking for secrets..."

STAGED=$(git diff --cached --name-only --diff-filter=ACMR 2>/dev/null || echo "")
if [ -z "$STAGED" ]; then
  # Nothing staged: scan every tracked file
  STAGED=$(git ls-files 2>/dev/null || echo "")
fi

for file in $STAGED; do
  [ -f "$file" ] || continue
  case "$file" in
    .env.example|*/.env.example) continue ;;
    */node_modules/*|node_modules/*) continue ;;
    scripts/*|.githooks/*|*.md) continue ;;
    tests/*|*/tests/*|*.test.*|*.spec.*) continue ;;
    docs/archive/*|tests/archive/*|tests/deprecated/*) continue ;;
    *package-lock.json|*yarn.lock|*pnpm-lock.yaml|*.lock) continue ;;
  esac
  # Binary files (images, fonts, archives, ...)
  status=0
  grep -Iq -e . -- "$file" || status=$?
  [ "$status" -eq 1 ] && continue
  [ "$status" -gt 1 ] && exit 2

  # Key text or the end of the line must follow: code that only names the header is fine
  check_pattern "$file" "-----BEGIN[A-Z ]*PRIVATE KEY-----([[:space:]]*$|(\\\\r)?(\\\\n)?[A-Za-z0-9+/]{16})" "PEM key block"
  check_pattern "$file" "password\s*[:=]\s*[\"'][^\"']{8,}" "hardcoded password"
  check_pattern "$file" "API_KEY\s*[:=]\s*[\"'][^\"']{8,}" "hardcoded API key"
  check_pattern "$file" "SECRET\s*[:=]\s*[\"'][^\"']{8,}" "hardcoded secret"
  check_pattern "$file" "JWT_SECRET\s*[:=]\s*[\"'][^\"']{8,}" "hardcoded JWT secret"
  check_pattern "$file" "mysql://[^\"' \t]+:[^\"' \t]+@" "MySQL connection string"
  check_pattern "$file" "mongodb(\+srv)?://[^\"' \t]+:[^\"' \t]+@" "MongoDB connection string"
  check_pattern "$file" "AKIA[0-9A-Z]{16}" "AWS access key"
  check_pattern "$file" "privateKey\s*[:=]\s*[\"'][A-Za-z0-9+/=]{20,}" "hardcoded private key"
  case "${file##*/}" in
    .env | .env.* | *.env | *.yml | *.yaml)
      check_pattern "$file" "$UNQUOTED" "unquoted secret" "$PLACEHOLDER"
      ;;
  esac
done

if [ "$FOUND" -eq 1 ]; then
  echo ""
  echo -e "${RED}Blocked: secrets detected. Remove them before committing.${NC}"
  exit 1
fi

echo -e "${GREEN}✓ No secrets found${NC}"
