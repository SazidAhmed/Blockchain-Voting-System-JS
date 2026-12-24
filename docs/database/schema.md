# Database Schema

## Overview

MySQL 8.4 database backing the voting system. Stores off-chain metadata, user profiles, and audit trails. Vote content stored encrypted on blockchain — database holds supporting data and cryptographic proofs.

**Database name:** `voting_db` (configurable via `DB_NAME` env var)

## Security Principles

1. **Minimal PII** — encrypted where stored
2. **Encrypted sensitive data** — `encrypted_profile_blob` (AES-256-GCM)
3. **Tamper-evident audit trail** — hash-chained `audit_logs`
4. **No plaintext ballots** — encrypted ballots and nullifier hashes only

## Tables

### `users`

Registered voters and administrators.

| Column                   | Type         | Constraints                 | Description                                  |
| ------------------------ | ------------ | --------------------------- | -------------------------------------------- |
| `id`                     | INT          | PK, AUTO_INCREMENT          |                                              |
| `institution_id`         | VARCHAR(50)  | UNIQUE, NOT NULL            | University student/employee ID               |
| `username`               | VARCHAR(100) | NOT NULL                    | Login username                               |
| `password`               | VARCHAR(60)  | NOT NULL                    | Bcrypt hash                                  |
| `role`                   | ENUM         | NOT NULL                    | student, teacher, staff, board_member, admin |
| `email`                  | VARCHAR(120) | UNIQUE, NOT NULL            |                                              |
| `public_key`             | TEXT         |                             | ECDSA P-256 public key for signing votes     |
| `encrypted_profile_blob` | TEXT         |                             | AES-256-GCM encrypted PII                    |
| `registration_status`    | ENUM         | DEFAULT 'pending'           | pending, verified, active, suspended         |
| `created_at`             | TIMESTAMP    | DEFAULT CURRENT_TIMESTAMP   |                                              |
| `updated_at`             | TIMESTAMP    | ON UPDATE CURRENT_TIMESTAMP |                                              |
| `last_login`             | TIMESTAMP    | NULL                        |                                              |
| `password_changed_at`    | BIGINT       | NULL                        | Epoch ms of the last password change or reset; older sessions are refused |

**Indexes:** (none redundant — UNIQUE indexes cover `institution_id`, `email`; standalone `idx_role` and `idx_registration_status` removed as low-cardinality)

### `elections`

Election configurations and threshold encryption parameters.

| Column                | Type         | Constraints                 | Description                                        |
| --------------------- | ------------ | --------------------------- | -------------------------------------------------- |
| `id`                  | INT          | PK, AUTO_INCREMENT          |                                                    |
| `title`               | VARCHAR(255) | NOT NULL                    |                                                    |
| `description`         | TEXT         |                             |                                                    |
| `start_date`          | DATETIME     | NOT NULL                    | Voting window start                                |
| `end_date`            | DATETIME     | NOT NULL                    | Voting window end                                  |
| `status`              | ENUM         | DEFAULT 'pending'           | pending, active, completed, cancelled, tallying    |
| `public_key`          | TEXT         | NOT NULL                    | RSA-2048 SPKI PEM public key for ballot encryption |
| `threshold_params`    | JSON         |                             | {t, n, shares}                                     |
| `eligible_roles`      | JSON         |                             | Array of allowed roles                             |
| `created_by`          | INT          | FK → users.id, NOT NULL     | Admin who created                                  |
| `created_at`          | TIMESTAMP    | DEFAULT CURRENT_TIMESTAMP   |                                                    |
| `updated_at`          | TIMESTAMP    | ON UPDATE CURRENT_TIMESTAMP |                                                    |
| `tally_completed_at`  | TIMESTAMP    | NULL                        |                                                    |
| `results_hash`        | VARCHAR(64)  |                             | SHA-256 of final tally                             |
| `is_locked`           | BOOLEAN      | DEFAULT FALSE               | Locked for editing                                 |
| `locked_at`           | TIMESTAMP    | NULL                        |                                                    |
| `locked_by`           | INT          | FK → users.id, NULL         |                                                    |
| `tally_key`           | TEXT         | NULL                        | AES-256-GCM key for encrypting vote tallies        |
| `results_released`    | BOOLEAN      | DEFAULT FALSE               | Whether plaintext results are publicly visible     |
| `results_released_at` | TIMESTAMP    | NULL                        | When results were released                         |

**Indexes:** `status`, `(start_date, end_date)`, `created_by`, `idx_auto_release (status, results_released, end_date)`

**Constraints:** CHECK `(end_date > start_date)`, FK `(locked_by)` → users(id) ON DELETE SET NULL

### `candidates`

Candidates per election.

| Column          | Type         | Constraints                           | Description     |
| --------------- | ------------ | ------------------------------------- | --------------- |
| `id`            | INT          | PK, AUTO_INCREMENT                    |                 |
| `election_id`   | INT          | FK → elections.id (CASCADE), NOT NULL |                 |
| `name`          | VARCHAR(255) | NOT NULL                              |                 |
| `description`   | TEXT         |                                       |                 |
| `metadata`      | JSON         |                                       | Additional data |
| `display_order` | INT          | DEFAULT 0                             | UI sort order   |
| `is_locked`     | BOOLEAN      | DEFAULT FALSE                         |                 |
| `locked_by`     | INT          | FK → users.id (SET NULL), NULL        |                 |
| `locked_at`     | TIMESTAMP    | NULL                                  |                 |
| `updated_at`    | TIMESTAMP    | ON UPDATE CURRENT_TIMESTAMP           |                 |
| `created_at`    | TIMESTAMP    | DEFAULT CURRENT_TIMESTAMP             |                 |

**Indexes:** `election_id`, `(election_id, name)`

### `voter_registrations`

Tracks which users are registered for which elections.

| Column               | Type         | Constraints                           | Description                        |
| -------------------- | ------------ | ------------------------------------- | ---------------------------------- |
| `id`                 | INT          | PK, AUTO_INCREMENT                    |                                    |
| `user_id`            | INT          | FK → users.id (CASCADE), NOT NULL     |                                    |
| `election_id`        | INT          | FK → elections.id (CASCADE), NOT NULL |                                    |
| `registration_token` | VARCHAR(255) | UNIQUE                                | Legacy registration token          |
| `status`             | ENUM         | DEFAULT 'registered'                  | registered, voted, revoked         |
| `registered_at`      | TIMESTAMP    | DEFAULT CURRENT_TIMESTAMP             |                                    |
| `voted_at`           | TIMESTAMP    | NULL                                  |                                    |

**Constraints:** UNIQUE `(user_id, election_id)`
**Indexes:** `user_id`, `election_id`, `status`, `(election_id, status)`

### `votes_meta`

On-chain vote metadata and nullifiers. No ballot content stored here.

| Column             | Type            | Constraints                            | Description                                   |
| ------------------ | --------------- | -------------------------------------- | --------------------------------------------- |
| `id`               | BIGINT UNSIGNED | PK, AUTO_INCREMENT                     |                                               |
| `tx_hash`          | VARCHAR(64)     | UNIQUE, NOT NULL                       | Blockchain transaction hash                   |
| `block_index`      | INT             | NOT NULL                               | Block number                                  |
| `election_id`      | INT             | FK → elections.id (RESTRICT), NOT NULL |                                               |
| `nullifier_hash`   | VARCHAR(64)     | UNIQUE, NOT NULL                       | SHA-256 of nullifier (double-vote prevention) |
| `cipher_ref`       | TEXT            |                                        | Reference to encrypted ballot                 |
| `encrypted_ballot` | TEXT            |                                        | Threshold-encrypted ballot data               |
| `signature`        | TEXT            | NULL                                   | ECDSA signature of vote package               |
| `voter_public_key` | TEXT            | NULL                                   | Public key for signature verification         |
| `merkle_root`      | VARCHAR(64)     |                                        | Merkle root of block                          |
| `merkle_proof`     | JSON            |                                        | Merkle inclusion proof                        |
| `timestamp`        | TIMESTAMP       | DEFAULT CURRENT_TIMESTAMP              |                                               |

**Indexes:** `tx_hash`, `election_id`, `nullifier_hash`, `block_index`, `timestamp`, `(election_id, block_index)`

### `otp_codes`

One-time password codes for voter registration.

| Column           | Type            | Constraints        | Description                              |
| ---------------- | --------------- | ------------------ | ---------------------------------------- |
| `id`             | BIGINT UNSIGNED | PK, AUTO_INCREMENT | Surrogate key (avoids string clustering) |
| `institution_id` | VARCHAR(64)     | UNIQUE, NOT NULL   | University ID, or `RESET:<ID>` for a password reset code |
| `code`           | VARCHAR(10)     | NOT NULL           | 8-digit OTP                              |
| `email`          | VARCHAR(255)    | NOT NULL           | Email for OTP delivery                   |
| `expires_at`     | BIGINT          | NOT NULL           | Unix timestamp in milliseconds           |
| `created_at`     | BIGINT          | NOT NULL           | Unix timestamp in milliseconds           |
| `attempts`       | INT             | DEFAULT 0          | Verification attempts                    |
| `verified`       | BOOLEAN         | DEFAULT FALSE      | Whether OTP was verified                 |
| `verified_at`    | BIGINT          | NULL               | Unix timestamp when verified             |
| `verification_token_hash` | CHAR(64) | NULL          | SHA-256 of the single-use registration token from `/verify-otp` |

**Indexes:** `institution_id` (UNIQUE)

### `token_blacklist`

Revoked JWT tokens.

| Column       | Type         | Constraints       | Description                 |
| ------------ | ------------ | ----------------- | --------------------------- |
| `jti`        | VARCHAR(255) | PK                | JWT ID claim                |
| `expires_at` | BIGINT       | NOT NULL, INDEXED | Unix timestamp (cleanup at) |

**Indexes:** `expires_at`

**Cleanup:** Backend runs periodic DELETE for expired tokens every hour.

### `audit_logs`

Tamper-evident audit trail with hash chaining.

| Column           | Type        | Constraints               | Description                                   |
| ---------------- | ----------- | ------------------------- | --------------------------------------------- |
| `id`             | BIGINT      | PK, AUTO_INCREMENT        |                                               |
| `event_type`     | VARCHAR(50) | NOT NULL                  | e.g. USER_REGISTERED, VOTE_CAST               |
| `event_category` | ENUM        | NOT NULL                  | auth, vote, election, node, admin, security   |
| `user_id`        | INT         | FK → users.id (SET NULL)  |                                               |
| `ip_address`     | VARCHAR(45) |                           |                                               |
| `user_agent`     | TEXT        |                           |                                               |
| `target_type`    | VARCHAR(50) |                           | e.g. election, vote, node                     |
| `target_id`      | VARCHAR(64) |                           |                                               |
| `details`        | JSON        |                           | Event details                                 |
| `severity`       | ENUM        | DEFAULT 'info'            | info, warning, error, critical                |
| `previous_hash`  | VARCHAR(72) |                           | Hash of previous entry (tamper-evident chain) |
| `log_hash`       | VARCHAR(72) |                           | `v2:` + HMAC-SHA256 of this entry             |
| `timestamp`      | TIMESTAMP(3) | DEFAULT CURRENT_TIMESTAMP(3) | Milliseconds are part of the hash         |

**Indexes:** `event_type`, `event_category`, `user_id`, `timestamp`, `severity`, `log_hash`, `(event_type, timestamp)`

**Tamper evidence:** Each entry includes `previous_hash` of the prior entry, forming a verifiable chain.

### `admin_audit_logs`

Admin panel action tracking.

| Column             | Type            | Constraints                       | Description                         |
| ------------------ | --------------- | --------------------------------- | ----------------------------------- |
| `id`               | BIGINT UNSIGNED | PK, AUTO_INCREMENT                |                                     |
| `admin_id`         | INT             | FK → users.id (CASCADE), NOT NULL |                                     |
| `action_type`      | VARCHAR(50)     | NOT NULL                          | e.g. CREATE_ELECTION, ACTIVATE_ELECTION, DELETE_ELECTION, RELEASE_RESULTS |
| `resource_type`    | VARCHAR(50)     | NOT NULL                          |                                     |
| `resource_id`      | INT             |                                   |                                     |
| `changes`          | MEDIUMTEXT      |                                   | JSON diff                           |
| `change_hash`      | VARCHAR(72)     |                                   | `v2:` + HMAC-SHA256 of the row and `previous_hash` |
| `previous_hash`    | VARCHAR(72)     | NULL                              | `change_hash` of the row before (NULL on rows from before migration 007) |
| `action_signature` | VARCHAR(64)     |                                   | ECDSA signature                     |
| `reason`           | VARCHAR(500)    |                                   |                                     |
| `ip_address`       | VARCHAR(45)     |                                   |                                     |
| `user_agent`       | TEXT            |                                   |                                     |
| `metadata`         | JSON            |                                   |                                     |
| `timestamp`        | DATETIME        | NOT NULL                          |                                     |
| `status`           | ENUM            | DEFAULT 'success'                 | success, failed                     |
| `verified`         | BOOLEAN         | DEFAULT FALSE                     |                                     |
| `created_at`       | TIMESTAMP       | DEFAULT CURRENT_TIMESTAMP         |                                     |

**Indexes:** `admin_id`, `action_type`, `resource_type`, `timestamp`, `(admin_id, timestamp)`

### `admin_security_logs`

Security-relevant events for admin monitoring.

| Column            | Type            | Constraints                       | Description                            |
| ----------------- | --------------- | --------------------------------- | -------------------------------------- |
| `id`              | BIGINT UNSIGNED | PK, AUTO_INCREMENT                |                                        |
| `admin_id`        | INT             | FK → users.id (CASCADE), NOT NULL |                                        |
| `event_type`      | VARCHAR(50)     | NOT NULL                          | e.g. FAILED_LOGIN, SUSPICIOUS_ACTIVITY |
| `severity`        | ENUM            | DEFAULT 'info'                    | info, warning, error, critical         |
| `description`     | VARCHAR(500)    |                                   |                                        |
| `metadata`        | JSON            |                                   |                                        |
| `timestamp`       | DATETIME        | NOT NULL                          |                                        |
| `acknowledged`    | BOOLEAN         | DEFAULT FALSE                     |                                        |
| `acknowledged_by` | INT             | FK → users.id (SET NULL)          |                                        |
| `acknowledged_at` | DATETIME        |                                   |                                        |
| `created_at`      | TIMESTAMP       | DEFAULT CURRENT_TIMESTAMP         |                                        |

**Indexes:** `admin_id`, `event_type`, `severity`, `timestamp`, `idx_acknowledged_by`

### `schema_migrations`

Tracks applied migrations.

| Column           | Type         | Constraints               | Description               |
| ---------------- | ------------ | ------------------------- | ------------------------- |
| `id`             | INT          | PK, AUTO_INCREMENT        |                           |
| `migration_name` | VARCHAR(255) | UNIQUE, NOT NULL          |                           |
| `applied_at`     | TIMESTAMP    | DEFAULT CURRENT_TIMESTAMP |                           |
| `checksum`       | VARCHAR(64)  |                           | SHA-256 of migration file |

## Views

### `v_active_elections`

Active/pending elections with counts. Joins `elections`, `candidates`, `voter_registrations`, `votes_meta`.

Columns: `id`, `title`, `description`, `start_date`, `end_date`, `status`, `candidate_count`, `registered_voters`, `votes_cast`

### `admin_activity_summary`

Admin action counts grouped by admin user. Tracks elections created/activated/deactivated, candidates added/deleted, failed actions, last action timestamp.

## Relationships

```text
users ──< elections (created_by)
users ──< voter_registrations (user_id)
users ──< audit_logs (user_id)
users ──< admin_audit_logs (admin_id)
users ──< admin_security_logs (admin_id, acknowledged_by)
elections ──< candidates (election_id, CASCADE)
elections ──< voter_registrations (election_id, CASCADE)
elections ──< votes_meta (election_id, RESTRICT)
```

## Index Strategy

| Table                       | Key Indexes                                    | Purpose                                       |
| --------------------------- | ---------------------------------------------- | --------------------------------------------- |
| `votes_meta`                | `nullifier_hash` (UNIQUE)                      | Double-vote prevention                        |
| `votes_meta`                | `tx_hash` (UNIQUE)                             | Receipt verification                          |
| `votes_meta`                | `election_id`                                  | Tally queries                                 |
| `votes_meta`                | `(election_id, block_index)`                   | Tally ordering per election                   |
| `audit_logs`                | `timestamp`                                    | Audit queries                                 |
| `audit_logs`                | `(event_type, timestamp)`                      | Time-range-per-type queries                   |
| `candidates`                | `(election_id, name)`                          | ORDER BY name in results                      |
| `voter_registrations`       | `(user_id, election_id)` (UNIQUE)              | Registration integrity                        |
| `voter_registrations`       | `(election_id, status)`                        | COUNT aggregates                              |
| `admin_audit_logs`          | `(admin_id, timestamp)`                        | Paginated admin audit                         |

## Migrations

| Migration | File                                                 | Changes                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 001       | `services/backend/migrations/001_initial_schema.sql` | **Consolidated initial schema** — All 11 tables (users, elections, candidates, voter_registrations, votes_meta, audit_logs, admin_audit_logs, admin_security_logs, otp_codes, token_blacklist, schema_migrations) and 2 views. Includes crypto fields, tally encryption, BIGINT PKs, composite indexes, FK constraints. |
| 002       | `services/backend/migrations/002_otp_registration_token.js` | Adds `otp_codes.verification_token_hash` and widens `otp_codes.institution_id` to VARCHAR(50). Run with `npm run migrate` in `services/backend`. |
| 003       | `services/backend/migrations/003_drop_unused_schema.js` | **Drops unused schema** — removes the tables `blind_tokens`, `vote_receipts`, `nodes`, `threshold_key_shares`, `tally_partial_decryptions`, `system_config`, the view `v_node_health`, and the `users` columns `pseudonym_id`, `encryption_public_key`, `mfa_enabled`, `mfa_secret`. Run with `npm run migrate` in `services/backend`. Idempotent, but it deletes the data in those tables and columns, so back up the database first. |

## See Also

- [Setup Guide](./setup.md)
- [Quick Reference](./reference.md)
