# CI Integration

## Workflows

### CI (`docker-build.yml`)

Triggers on push/PR to `main` or `dev`. Runs:

1. **`scripts/ci.sh`** — single source of truth, runs locally and in CI:
   - Secrets scan of all tracked files: PEM private keys, database URLs with passwords, quoted secrets, and unquoted ones in env and YAML files (`scripts/check-secrets.sh`)
   - JS syntax check (`scripts/check-syntax.sh`)
   - Branch name validation (`scripts/check-branch-name.sh`)
   - `.env.example` check (`scripts/check-env-example.sh`)
   - Unit tests (`node --test "tests/unit/*.test.js"`)
   - Docker build of `docker-compose.yml`, using a throwaway env file with
     generated secrets (your own `.env` is not read or changed)
   - Config check and Docker build of the production stack (`docker-compose.prod.yml`)
   - All integration test categories (`tests/run-tests.sh all`) on the isolated
     test stack (`docker-compose.test.yml`: own ports and volumes)
   - Cleanup of the test stack only (`down -v`); development volumes are untouched

2. **Trivy vulnerability scan** — filesystem scan, results uploaded to GitHub Security tab. The job **fails** on HIGH or CRITICAL findings that have a fix available. The action is pinned to a commit.

On failure, docker logs output for debugging.

### PR Automation (`pr-automation.yml`)

Triggers on PR open/sync/reopen/edit. Three jobs:

- **auto-label** — Labels PR by changed paths via `.github/labeler.yml`
- **pr-validation** — Validates title format (Conventional Commits), checks description length (≥20 chars), enforces linked issue reference
- **pr-comment** — Posts/updates CI summary comment on PR

## CI Script

`scripts/ci.sh` is designed to run identically in CI and locally:

```bash
bash scripts/ci.sh
```

Exits 0 on success, 1 on failure.

## Workflow Reference

See [github-workflow.md](../development/github-workflow.md) for full PR and branch workflow.
