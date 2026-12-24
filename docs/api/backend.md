# Backend API

Express 5 · Port 3000 · MySQL 8.4

## Base URL

```text
http://localhost:3000
```

## Auth

JWT-based with HS256 only (algorithm restricted to prevent algorithm confusion attacks). Token set as httpOnly cookie only — never returned in response body. Two middleware layers:

- `auth` — any authenticated user (middleware/auth.js:5)
- `adminAuth` — admin or board_member role only (middleware/auth.js:35)

### CSRF Protection

Double-submit cookie pattern. Server sets `csrf-token` cookie; client sends it back as `x-csrf-token` header on state-changing requests. Server validates both tokens match. The public auth endpoints (`/login`, `/register`, `/send-otp`, `/verify-otp`, `/password-reset/code`, `/password-reset`) are CSRF-exempt: there is no session to protect, and a fresh browser has no token yet.

### Token Revocation

Tokens include a `jti` (JWT ID) claim. Revoked tokens are added to a blacklist. Logout and password change invalidate the current token.

### Account Check

On every request the `auth` middleware reads the user row once. A deleted user is answered `401`. A user with `registration_status = 'suspended'` is answered `403` (`code: ACCOUNT_SUSPENDED`), so a suspended account can neither use an old session nor vote. A token issued before `users.password_changed_at` (the `iat` second is older than the second of the change) is answered `401` (`code: PASSWORD_CHANGED`). Login refuses a suspended user with the same `403`, but only after the password was correct.

### Logout

`POST /api/users/logout` — invalidates the current JWT and clears the session cookie of the calling app only, so logging out of the admin panel does not end a voter session in the same browser.

### Calling App

Both web apps send `x-client-app: voter` or `x-client-app: admin`. The backend then reads only that app's cookie (`voter_token` or `admin_token`). Without the header, or with any other value, it uses the first cookie it finds, admin first (scripts and curl).

### Password Change

See `POST /api/users/change-password` and the password reset routes below. A change or reset sets `users.password_changed_at`, which ends every session issued before it.

## Rate Limiting

| Limiter           | Window | Max  | Counted per       | Applied To                                         |
| ----------------- | ------ | ---- | ----------------- | -------------------------------------------------- |
| `registerLimiter` | 15m    | 5    | address + account | POST /api/users/register                           |
| `loginLimiter`    | 15m    | 30   | address + account | POST /api/users/login (failed attempts only)       |
| `otpLimiter`      | 15m    | 5    | address + account | POST /api/users/send-otp, /verify-otp              |
| `userCodeLimiter` | 15m    | 10   | user              | POST /me/signing-key/code, PUT /me/signing-key     |
| `changePasswordLimiter` | 15m | 10 | user              | POST /api/users/change-password (failed only)      |
| `resetCodeLimiter` | 15m   | 5    | ID (any address)  | POST /api/users/password-reset/code                |
| `resetLimiter`    | 15m    | 10   | ID (any address)  | POST /api/users/password-reset                     |
| `authIpLimiter`   | 15m    | 6000 | address           | all of the three above together                    |
| `lookupLimiter`   | 15m    | 6000 | address           | GET /api/users/institution-lookup/:id              |
| `voteLimiter`     | 1h     | 10   | account           | POST /api/elections/:id/vote                       |
| `generalLimiter`  | 15m    | 100000 | address         | every request                                      |

All return `429 Too Many Requests` with `RateLimit-*` headers. Voters on campus
share one public address, so sign-in limits are counted per address + account;
the per-address ceilings are set with `RATE_LIMIT_*` (see the environment docs).

**Body parser limit:** 1mb max payload. **Trust proxy:** off unless `TRUST_PROXY` is set (`1` behind the provided nginx). **404 handler:** returns `{ "error": "Not Found", "message": "<method> <path> does not exist", "status": 404 }` without exposing available routes.

## CORS

Origins from `CORS_ALLOWED_ORIGINS` env var (comma-separated), or fallback to `localhost:5173`, `localhost:5174`, `127.0.0.1:5173`, `127.0.0.1:5174`. Credentials enabled. Requests with no `Origin` header (curl, server-to-server) allowed for dev.

## Common Headers

```text
Content-Type: application/json
csrf-token cookie → x-csrf-token header (state-changing requests)
x-client-app: voter | admin (sent by the two web apps)
```

## Error Response Shape

```json
{ "message": "error description" }
```

In non-production, a `stack` field is also returned.

---

## Users

### `GET /api/users/institution-lookup/:institutionId`

Look up a member in the institutional directory. Proxies to institution-api `GET /api/lookup/:institutionId`.

**Auth:** none

**Rate limit:** lookupLimiter (6000 per 15 min per address)

**Validation:** `institutionId` must match `^[A-Za-z0-9_-]{3,50}$` (normalised to upper case); anything else returns 400. The email is masked.

**Response 200:**

```json
{
  "institutionId": "STU00001",
  "fullName": "John Smith",
  "email": "j****1@university.edu",
  "role": "student",
  "department": "Computer Science",
  "year": "1st Year",
  "isVoter": false
}
```

### `POST /api/users/send-otp`

Send an 8-digit code to the member's institutional email.

**Auth:** none

**Body:**

```json
{ "institutionId": "STU00001" }
```

**Response 200:**

```json
{
  "message": "Verification code sent to your institutional email.",
  "maskedEmail": "j***@university.edu",
  "expiresInMinutes": 10
}
```

### `POST /api/users/verify-otp`

Verify the OTP code. Required before registration. An ID that is already registered is answered `400` before the code store is touched, so guesses here cannot use up a registered voter's new-device code. Attempts are counted atomically (3 per code). On success the response carries a single-use `registrationToken` (valid 15 minutes) that must be sent to `/api/users/register` from the same client; while it is valid, nobody can request a new code for the same ID.

**Auth:** none

**Body:**

```json
{ "institutionId": "STU00001", "code": "12345678" }
```

**Response 200:**

```json
{ "message": "Email verified successfully.", "verified": true, "registrationToken": "64-hex single-use token" }
```

### `POST /api/users/register`

Register a new voter. Requires the `registrationToken` from `/verify-otp`; it is consumed atomically, so only one registration can use it. Client-side key generation required — server does not generate keys. Auto-registers user for all active/pending elections.

**Auth:** none

**Rate limit:** registerLimiter (5/15m)

**Body:**

```json
{
  "institutionId": "STU00001",
  "password": "strongPassword123",
  "publicKey": "ecdsa-p256-public-key-base64",
  "registrationToken": "token from /verify-otp"
}
```

**Response 403:** `{ "message": "...", "requiresOTP": true }` when the token is missing, wrong, expired or already used.

**Response 201:**

```json
{
  "user": {
    "id": 1,
    "institutionId": "STU00001",
    "username": "John Smith",
    "role": "student",
    "email": "john.smith1@university.edu",
    "publicKey": "..."
  },
  "electionsRegistered": 2
}
```

### `POST /api/users/login`

Authenticate. JWT set as httpOnly cookie.

**Auth:** none

**Rate limit:** loginLimiter (30 failed attempts per 15 minutes per address and account; successful logins are not counted)

**Body:**

```json
{
  "institutionId": "STU00001",
  "password": "strongPassword123",
  "loginType": "voter"
}
```

| Field           | Type   | Required | Description                                                                             |
| --------------- | ------ | -------- | --------------------------------------------------------------------------------------- |
| `institutionId` | string | yes      | Institution ID                                                                          |
| `password`      | string | yes      | Account password                                                                        |
| `loginType`     | string | no       | `"voter"` or `"admin"` — filters by role. Omit for any-role login (backward compatible) |

`institutionId` is trimmed and upper-cased, then must match letters, digits, hyphen and underscore, 3–50 characters. Any other value is answered `400` with `"Invalid credentials"`.

**Error responses:**

| Status | Condition                                               |
| ------ | ------------------------------------------------------- |
| 400    | Invalid credentials (generic, no distinction)           |
| 400    | `loginType: "voter"` but user is admin/board_member     |
| 400    | `loginType: "admin"` but user is not admin/board_member |
| 403    | Password correct, but the account is suspended          |

**Response 200:** Sets `token` httpOnly cookie. Body includes `user` only (token never exposed to client-side JS):

```json
{
  "user": {
    "id": 1,
    "institutionId": "STU00001",
    "username": "John Smith",
    "role": "student",
    "email": "...",
    "publicKey": "..."
  }
}
```

### `GET /api/users/me`

Get the current authenticated user's profile.

**Auth:** required

**Response 200:**

```json
{
  "id": 1,
  "institutionId": "STU00001",
  "username": "John Smith",
  "role": "student",
  "email": "john.smith1@university.edu",
  "publicKey": "...",
  "createdAt": "2026-07-15T12:00:00.000Z"
}
```

### `POST /api/users/me/signing-key/code`

Email an 8-digit code to the logged-in voter. The code is needed to replace
the signing key (new device, or browser storage was cleared).

**Auth:** required. **Rate limit:** `userCodeLimiter` (10 per 15 minutes per user).

**Response 200:** `{ "message": "...", "maskedEmail": "j***n@university.edu", "expiresInMinutes": 10 }`

### `PUT /api/users/me/signing-key`

Replace the voter's signing key. The voter app calls this when the device has
no usable voting keys. The nullifier is derived from the user ID, so a new key
cannot be used to vote twice. The change is written to the audit log
(`SIGNING_KEY_REPLACED`).

**Auth:** required. **Rate limit:** `userCodeLimiter`.

**Body:**

```json
{
  "password": "account password",
  "code": "12345678",
  "publicKey": "base64 SPKI DER, ECDSA P-256"
}
```

**Response 200:** `{ "message": "Signing key replaced", "publicKey": "..." }`

**Errors:** `400` wrong password, wrong or expired code, or a key that is not P-256.

### `POST /api/users/change-password`

Change the password of the logged-in user (voter or admin). Every session issued before the change ends, including this one: the cookie is cleared and the caller logs in again. Written to the audit log (`PASSWORD_CHANGED`).

**Auth:** required. **Rate limit:** `changePasswordLimiter`.

**Body:** `{ "currentPassword": "...", "newPassword": "..." }`. The new password follows the registration rules (8-255 characters with upper case, lower case and a digit) and must differ from the current one.

**Response 200:** `{ "message": "Password changed. Please log in again." }`

**Errors:** `400` wrong current password or invalid new password.

### `POST /api/users/password-reset/code`

Email an 8-digit reset code to the address stored on the voter's account. Voters only: admin and board_member accounts cannot be reset by email, because the mailbox alone would then give admin rights. The code is stored under the key `RESET:<ID>` in `otp_codes`, separate from registration and new-device codes. Unknown, admin and suspended accounts get the same answer as a real voter and nothing is sent.

**Auth:** none. **Rate limit:** `resetCodeLimiter`.

**Body:** `{ "institutionId": "STU00001" }`

**Response 200:** `{ "message": "If this ID belongs to a voter account, ...", "expiresInMinutes": 10 }`

### `POST /api/users/password-reset`

Set a new password with the emailed code. The code works once (3 guesses per code). Every older session ends. Written to the audit log (`PASSWORD_RESET`). The voting key in the voter's browser is locked with the old password, so the voter sets up the device again before voting (see the signing-key routes).

**Auth:** none. **Rate limit:** `resetLimiter`.

**Body:** `{ "institutionId": "STU00001", "code": "12345678", "newPassword": "..." }`

**Response 200:** `{ "message": "Password changed. You can log in now." }`

**Errors:** `400` invalid password format, or `"The code is not valid or has expired..."` for every other failure (wrong code, no code, admin or suspended account), so the answer does not reveal account state.

---

## Elections

Election routes are split into four files under `routes/elections/`: `crud.js` (create/update/delete, status transitions), `candidates.js` (candidate management), `voting.js` (vote casting, registration, double-vote prevention), `results.js` (admin election list, admin audit logs, result release). All routes are mounted under `/api/elections`.

Election status follows a state machine: `pending → active → completed`. Status transitions are enforced — invalid transitions return 403. A scheduler completes an active election within a minute of its end date and releases its results.

### `GET /api/elections`

List elections: active ones first, then pending, then the rest, newest first inside each group.

**Auth:** none

**Query:** `?limit=20&offset=0` — `limit` defaults to 20 and is capped at 200; invalid or negative values fall back to the defaults. The answer is a plain array, so ask for more while it holds `limit` rows.

**Response 200:** Array of `{ id, title, description, start_date, end_date, status, created_at }`

### `GET /api/elections/my-votes`

IDs of the elections the caller has voted in.

**Auth:** required

**Response 200:** `{ "electionIds": [1, 2] }`

### `GET /api/elections/:id`

Get a single election with candidates and, once results are released, the vote tally. Nothing is decrypted before release. After release the tally is computed from the blockchain ledger (authority signatures re-verified, one ballot per nullifier, only ballots for this election's candidates) and cached; the response adds `totalVotes` and an `integrity` object (`source`, `ledgerVotes`, `recordedVotes`, `consistent`, `invalidBallots`, `rejectedSignatures`, `duplicateNullifiers`). `consistent: false` means the ledger and the database disagree; the web apps show a warning. If the ledger is unreachable the response carries `tallyError` and null counts.

**Auth:** none

**Response 200 (results not released):**

```json
{
  "id": 1,
  "title": "Student Union President",
  "description": "...",
  "start_date": "2026-08-01T00:00:00.000Z",
  "end_date": "2026-08-02T00:00:00.000Z",
  "status": "active",
  "public_key": "...",
  "created_at": "2026-07-15T12:00:00.000Z",
  "candidates": [
    { "id": 1, "name": "Alice", "description": "...", "votes_count": null }
  ],
  "resultsReleased": false
}
```

**Response 200 (results released):**

```json
{
  "id": 1,
  "title": "Student Union President",
  "candidates": [
    { "id": 1, "name": "Alice", "description": "...", "votes_count": 42 }
  ],
  "totalVotes": 100,
  "resultsReleased": true
}
```

### `POST /api/elections`

Create an election. Auto-registers all existing verified users.

Send `startDate` and `endDate` as ISO 8601 with a time zone (`Z` or an offset).
A value without a zone is read in the backend's own zone (UTC in Docker).

**Auth:** adminAuth

**Body:**

```json
{
  "title": "Student Union President",
  "description": "Vote for your next president",
  "startDate": "2026-08-01T00:00:00Z",
  "endDate": "2026-08-02T00:00:00Z",
  "candidates": [
    { "name": "Alice", "description": "Platform A" },
    { "name": "Bob", "description": "Platform B" }
  ]
}
```

**Response 201:**

```json
{
  "message": "Election created successfully",
  "electionId": 1,
  "title": "...",
  "startDate": "...",
  "endDate": "...",
  "publicKey": "..."
}
```

### `PUT /api/elections/:id`

Update a **pending, unlocked** election that has not started. The new start date must be in the future. Text is validated as on create and stored as typed; the web apps escape it when they show it. Candidates with an `id` must belong to this election (any other id returns 400); candidates without an `id` are added; omitted ones are removed. The change is recorded in the admin audit log.

**Auth:** adminAuth

**Body:** `{ "title", "description", "startDate", "endDate", "candidates": [{ "id"?, "name", "description"? }] }`

**Response 403:** election locked, not pending, or already started.

### `PATCH /api/elections/:id/status`

Update election status. Valid transitions: `pending → active`, `active → completed`. `completed` has no further transitions.

Activation needs at least 2 candidates and an end date in the future.

**Auth:** adminAuth

**Body:** `{ "status": "active"|"completed" }`

**Response 400:** unknown status, fewer than 2 candidates, or the end date has passed.

**Response 403:** transition not allowed.

### `PATCH /api/elections/:id/lock`

Lock an election to prevent further mutations. Sets `is_locked=true` on election and all candidates. Locking a locked election again succeeds. The admin panel has no button for it.

**Auth:** adminAuth

**Response 200:**

```json
{ "message": "Election locked successfully" }
```

### `DELETE /api/elections/:id`

Delete an election and its candidates and registrations. Refused (403) for a locked election, for an active election that has started, and for any election with recorded votes. The lock is checked again inside the delete transaction with the row locked, so a lock set meanwhile is not missed.

**Auth:** adminAuth

### `POST /api/elections/:id/release`

Release election results. Allowed only after voting has ended (`status = completed` or `end_date` passed); once `end_date` passes the scheduler completes the election and releases the results by itself. After release, `GET /api/elections/:id` returns per-candidate `votes_count` tallied from the blockchain ledger.

**Auth:** adminAuth

**Response 200:**

```json
{
  "message": "Results released successfully",
  "resultsReleased": true
}
```

**Response 400:** `{ "message": "Results already released" }`

**Response 403:** `{ "message": "Results can only be released after voting has ended" }`

**Response 404:** `{ "message": "Election not found" }`

### `POST /api/elections/:id/register`

Register the authenticated user for an election.

**Auth:** required

**Response 201:**

```json
{
  "message": "Successfully registered for election",
  "electionId": 1,
  "registrationToken": "..."
}
```

### `GET /api/elections/:id/registration-status`

Check if current user is registered for an election.

**Auth:** required

**Response 200:** `{ "registered": true, "status": "registered"|"voted"|null, "serverTime": 1720000000000 }`. `serverTime` is the server clock in ms; the vote page uses it to decide whether voting is open, so a wrong device clock does not matter.

### `POST /api/elections/:id/candidates`

Add a candidate. Allowed only while the election is pending and not locked; otherwise 403. `name` is 2-255 characters, `description` is optional and at most 1000, and an election holds at most 50 candidates; otherwise 400.

**Auth:** adminAuth

**Body:** `{ "name": "Candidate Name", "description": "..." }`

### `DELETE /api/elections/:electionId/candidates/:candidateId`

Remove a candidate. Allowed only while the election is pending and not locked; otherwise 403, because removing one later would change the result.

**Auth:** adminAuth

---

## Voting

### `GET /api/elections/:id/nullifier`

Returns the caller's nullifier for the election, `HMAC-SHA256(NULLIFIER_SECRET, electionId, userId)`, and the server time. The client signs its vote package over exactly this nullifier and uses `serverTime` as the package timestamp, never the device clock. See [vote-integrity.md](../architecture/vote-integrity.md).

**Auth:** required. `admin` and `board_member` get 403.

**Response 200:** `{ "nullifier": "64-hex", "serverTime": 1720000000000 }`

### `POST /api/elections/:id/vote`

Cast a vote. The client encrypts the ballot with the election key and signs the package with the key registered for the account. The backend then:

- refuses `admin` / `board_member` accounts (403);
- requires the timestamp to be within 15 minutes in the past / 2 minutes in the future;
- requires the election to be `active` and between its start and end dates;
- requires `publicKey` to equal the account's registered key and `nullifier` to equal the server-derived value;
- verifies the signature, then records the vote in one transaction with the voter's registration row locked, submitting a vote-authority-signed ledger transaction (no voter identity) to the node before committing;
- answers once the vote is committed and the participation audit entry is written. Mining happens afterwards in the background (one loop per backend process), so `blockIndex` in the receipt is the node's planned block, not a confirmation. The node keeps pending votes on disk and the tally mines before it counts.

**Auth:** required

**Rate limit:** voteLimiter (10/h)

**Request payload** (all fields except `electionId` are required):

```json
{
  "encryptedBallot": "base64-encrypted-ballot",
  "nullifier": "64-hex value from GET /api/elections/:id/nullifier",
  "signature": "ecdsa-p1363-signature-base64",
  "publicKey": "registered-ecdsa-public-key-base64 (SPKI)",
  "timestamp": 1720000000000,
  "electionId": "1"
}
```

**Response 200:**

```json
{
  "message": "Vote cast successfully",
  "receipt": {
    "receiptId": "opaque-receipt-id-hex",
    "transactionHash": "sha256-tx-hash",
    "blockIndex": 0,
    "timestamp": 1720000000000
  }
}
```

**Errors:** 400 (invalid package, nullifier, key or signature; already voted), 403 (administrator; voting closed), 409 (vote already recorded / in progress; when the ledger already held the vote but the database did not, the database is completed from the ledger and the response carries that vote's `receipt`), 503 (blockchain node unavailable — nothing was recorded).

### Vote Lifecycle

1. `GET /api/users/institution-lookup/:id` — verify member exists
2. `POST /api/users/send-otp` — get OTP email
3. `POST /api/users/verify-otp` — confirm OTP
4. `POST /api/users/register` — create account (keys generated client-side)
5. `POST /api/users/login` — authenticate, receive JWT
6. `GET /api/elections` — list active elections
7. `GET /api/elections/:id/nullifier` — get the voter's server-derived nullifier
8. `POST /api/elections/:id/vote` — cast encrypted, signed ballot
9. Backend submits the vote-authority-signed transaction to the node `POST /vote`
10. Receipt returned with transaction hash for verification; the vote is mined into a block right after the reply

---

## Admin / Audit

All admin endpoints pass through audit logging middleware that records admin actions (who, what, when) for compliance. A refused action is recorded with its HTTP status and the message the admin saw.

### `GET /api/elections/admin/all`

Get all elections with statistics (`candidates_count`, `registrations_count`, `votes_count`) and their candidates. Nothing is tallied here: each candidate's `votes_count` is `null`. Use `GET /api/elections/:id` for one election's counts, `integrity` and `tallyError`.

**Auth:** adminAuth

### `GET /api/elections/admin/audit-logs`

Audit rows of all admins, newest first, each with the admin's name (`admin_name`).

**Auth:** adminAuth

**Query:** `?adminId=&action=&status=&limit=100&offset=0`. All filters are optional. `action` is an action type such as `CREATE_ELECTION`; `status` is `success` or `failed` (anything else returns 400); `limit` is at most 200.

**Response 200:** `{ "logs": [...], "total": 42 }`; `total` counts the rows matching the filters.

### `POST /api/elections/admin/verify-audit-integrity/:logId`

**Auth:** adminAuth

Checks the row's keyed hash and the whole `audit_logs` chain.

**Response 200:** `{ "valid": true, "reason": "..." }`. `legacy: true` marks a row written before keyed hashes existed, which cannot be checked.

---

## Blockchain (read-only, public)

Sanitised, cached (3 s) copies of node data for the explorers. Browsers never call the nodes and never hold a node API key. Vote transactions are returned without `voterId`, `publicKey` or `signature`.

- `GET /api/blockchain/chain?last=N` → `{ chain, length, from, totalVotes }` — the newest N blocks (default 200, rounded up to a multiple of 200, max 2000). `length` is the total number of blocks.
- `GET /api/blockchain/node-status`
- `GET /api/blockchain/network-status`

**Response 503:** node unavailable.

## Admin / Institution Directory

Manage the institutional directory (voter eligibility). **Auth:** required, admin or board_member. Writes are recorded in `admin_audit_logs`. The backend forwards to institution-api with the server-side `INSTITUTION_API_KEY`; the admin panel no longer receives that key.

- `GET /api/admin/institution/members?page&limit&role&voter` — `limit` ≤ 100; `role` ∈ student/teacher/staff; `voter` ∈ true/false
- `GET /api/admin/institution/search?q` — 2-100 characters
- `POST /api/admin/institution/members` — `{ institution_id, full_name, email, role, department, year_level? }`
- `PUT /api/admin/institution/members/:id` — same fields except `institution_id`
- `DELETE /api/admin/institution/members/:id`

Invalid IDs, emails, roles or missing fields return 400.

## Health

### `GET /health`

**Auth:** none

**Response 200:** `{ "status": "ok", "message": "Server is running" }`
