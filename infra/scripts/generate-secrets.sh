#!/bin/bash
# generate-secrets.sh — Generate missing or placeholder secrets and persist to .env
# Called by docker-start.sh before docker compose up.
# In production, set secrets via env vars / secrets manager instead.
#
# A value counts as "missing" when it is empty or still a shipped placeholder
# (anything containing "change-me"). Real values are never overwritten.

set -e

ENV_FILE="${1:-.env}"
ENV_EXAMPLE=".env.example"

# ── Helpers ──────────────────────────────────────────────────────────
gen_hex() {
  # $1 = byte length (default 32 → 64 hex chars)
  local len="${1:-32}"
  if command -v openssl &>/dev/null; then
    openssl rand -hex "$len"
  elif command -v node &>/dev/null; then
    node -e "process.stdout.write(require('crypto').randomBytes($len).toString('hex'))"
  else
    # Fallback: /dev/urandom (Linux, Git Bash, WSL)
    head -c "$len" /dev/urandom | od -An -tx1 | tr -d ' \n' | head -c "$((len * 2))"
  fi
}

# Current value of KEY (without inline "# comment"), empty if absent
get_value() {
  local key="$1"
  grep -E "^${key}=" "$ENV_FILE" 2>/dev/null | head -n1 | cut -d= -f2- | sed -E 's/[[:space:]]+#.*$//; s/^[[:space:]]+//; s/[[:space:]]+$//'
}

needs_value() {
  local value
  value=$(get_value "$1")
  [ -z "$value" ] || [[ "$value" =~ [Cc][Hh][Aa][Nn][Gg][Ee][-_]?[Mm][Ee] ]]
}

set_value() {
  local key="$1"
  local value="$2"
  if grep -qE "^${key}=" "$ENV_FILE"; then
    if sed --version >/dev/null 2>&1; then
      sed -i "s|^${key}=.*|${key}=${value}|" "$ENV_FILE"   # GNU sed
    else
      sed -i '' "s|^${key}=.*|${key}=${value}|" "$ENV_FILE" # BSD sed
    fi
  else
    printf '%s=%s\n' "$key" "$value" >>"$ENV_FILE"
  fi
}

changed=0
db_changed=0

ensure_secret() {
  local key="$1"
  local desc="$2"
  local len="${3:-32}"
  if needs_value "$key"; then
    set_value "$key" "$(gen_hex "$len")"
    echo "  generated $key ($desc)"
    changed=1
    return 0
  fi
  return 1
}

# Make MIRROR equal SOURCE (e.g. DB_PASSWORD must match MYSQL_PASSWORD)
sync_value() {
  local source="$1"
  local mirror="$2"
  local value
  value=$(get_value "$source")
  if [ -n "$value" ] && [ "$(get_value "$mirror")" != "$value" ]; then
    set_value "$mirror" "$value"
    echo "  synced $mirror with $source"
    changed=1
  fi
}

# ── Main ─────────────────────────────────────────────────────────────
if [ ! -f "$ENV_FILE" ]; then
  if [ -f "$ENV_EXAMPLE" ]; then
    cp "$ENV_EXAMPLE" "$ENV_FILE"
    chmod 600 "$ENV_FILE" 2>/dev/null || true
    echo "Created $ENV_FILE from $ENV_EXAMPLE"
  else
    echo "Error: neither $ENV_FILE nor $ENV_EXAMPLE found" >&2
    exit 1
  fi
fi

echo "Checking secrets in $ENV_FILE ..."

ensure_secret "JWT_SECRET" "JWT signing key (HS256, 128 hex)" 64 || true
ensure_secret "NULLIFIER_SECRET" "nullifier HMAC key" 32 || true
ensure_secret "BLOCKCHAIN_API_KEY" "blockchain node API key (server-only)" 32 || true
ensure_secret "INSTITUTION_API_KEY" "institution API key (server-only)" 32 || true
ensure_secret "GRAFANA_ADMIN_PASSWORD" "Grafana admin password" 16 || true

if ensure_secret "MYSQL_PASSWORD" "MySQL application user password" 24; then db_changed=1; fi
if ensure_secret "MYSQL_ROOT_PASSWORD" "MySQL root password" 24; then db_changed=1; fi
sync_value "MYSQL_PASSWORD" "DB_PASSWORD"
sync_value "MYSQL_ROOT_PASSWORD" "DB_ROOT_PASSWORD"

if [ "$changed" -eq 0 ]; then
  echo "  All secrets already present."
else
  chmod 600 "$ENV_FILE" 2>/dev/null || true
  echo "  Secrets persisted to $ENV_FILE"
fi

if [ "$db_changed" -eq 1 ]; then
  echo ""
  echo "  NOTE: MySQL passwords were regenerated. If the MySQL volume was already"
  echo "  initialised with the old values, recreate it:"
  echo "    docker compose -f infra/docker/docker-compose.yml down -v"
fi
