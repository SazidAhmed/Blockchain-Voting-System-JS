# Institution API

Express 4 · Port 4000 · MySQL 8.4

Mock directory service for voter registration. Provides the institutional member database that the backend queries during user registration.

## Base URL

```text
http://localhost:4000
```

## Authentication

**All endpoints require an API key via `x-api-key` header** (set via `INSTITUTION_API_KEY` env var). Except `/api/health`, which is public.

**As of audit resolution C-09:** All data-returning endpoints (`/api/lookup/:institutionId`, `/api/members`, `/api/search`) require authentication to prevent PII disclosure.

## CORS

None. Browsers never call this service; only the backend does, with the API key. `CORS_ALLOWED_ORIGINS` is read by the backend alone.

## Rate Limiting

This service has no rate limit of its own. The backend is its only caller and applies the limits (see [backend.md](backend.md)).

## Error Response Shape

```json
{ "message": "error description" }
```

Generic errors prevent information disclosure. Detailed errors logged server-side only.

---

## Health

### `GET /api/health`

**Auth:** none

**Response 200:**

```json
{ "status": "ok", "members": 500 }
```

---

## Members

### `GET /api/members`

List members with pagination and optional filtering.

**Auth:** API key required (`x-api-key` header)

**Query Parameters:**

| Param   | Type    | Default | Description                        |
| ------- | ------- | ------- | ---------------------------------- |
| `page`  | int     | 1       | Page number                        |
| `limit` | int     | 50      | Items per page (max 200)           |
| `role`  | string  | —       | Filter: student, teacher, staff    |
| `voter` | boolean | —       | Filter: true (voters), false (non) |

**Response 200:**

```json
{
  "members": [
    {
      "id": 1,
      "institution_id": "STU00001",
      "full_name": "John Smith",
      "email": "john.smith1@university.edu",
      "role": "student",
      "department": "Computer Science",
      "year_level": "1st Year",
      "is_voter": 0
    }
  ],
  "pagination": { "page": 1, "limit": 50, "total": 500, "pages": 10 },
  "stats": { "total": 500, "voters": 120, "available": 380 }
}
```

### `POST /api/members`

Create a new member record.

**Auth:** API key required (`x-api-key` header)

**Body:**

```json
{
  "institution_id": "STU00001",
  "full_name": "John Smith",
  "email": "john.smith1@university.edu",
  "role": "student",
  "department": "Computer Science",
  "year_level": "1st Year"
}
```

`role` must be one of: `student`, `teacher`, `staff`.

Length limits match the table columns (see [Database](#database)). A value over its limit returns `400` with `{ "message": "<field> must be at most <n> characters." }`: `institution_id` 20, `full_name` 100, `email` 120, `department` 100, `year_level` 20.

**Response 201:** Full member record.

### `PUT /api/members/:institutionId`

Update a member's details. Same body as POST, without `institution_id`. The same length limits apply.

**Auth:** API key required (`x-api-key` header)

**Response 200:** Updated member record.

### `PATCH /api/members/:institutionId/voter`

Mark or unmark a member as a registered voter. Called by backend during registration.

**Auth:** API key required (`x-api-key` header)

**Body:** `{ "is_voter": true }`

**Response 200:** `{ "institutionId": "STU00001", "is_voter": true }`

### `DELETE /api/members/:institutionId`

Delete a member. Fails with 409 if the member is already marked as a voter.

**Auth:** API key required (`x-api-key` header)

---

## Lookup & Search

### `GET /api/lookup/:institutionId`

Look up a single member by institution ID. Used by backend during OTP and registration flows.

**Auth:** API key required (`x-api-key` header)

**Response 200:**

```json
{
  "institutionId": "STU00001",
  "fullName": "John Smith",
  "email": "john.smith1@university.edu",
  "role": "student",
  "department": "Computer Science",
  "year": "1st Year",
  "isVoter": false
}
```

### `GET /api/search`

Search members by institution ID or full name.

**Auth:** API key required (`x-api-key` header)

**Query:** `?q=John` (minimum 2 characters)

**Response 200:**

```json
{
  "results": [
    {
      "institution_id": "STU00001",
      "full_name": "John Smith",
      "email": "...",
      "role": "student",
      "department": "...",
      "year_level": "1st Year",
      "is_voter": 0
    }
  ]
}
```

---

## Seed Data

Outside production, `config/database.js` seeds a sample directory of 500 members when `institution_members` is empty. Production never seeds: it logs that the directory is empty and waits for real members.

| Role    | Count | ID Pattern          | Domain                  |
| ------- | ----- | ------------------- | ----------------------- |
| Student | 350   | STU00001–STU00350   | @university.edu         |
| Teacher | 100   | TEACH0001–TEACH0100 | @faculty.university.edu |
| Staff   | 50    | STAFF0001–STAFF0050 | @staff.university.edu   |

Seeded in batches of 50 rows per insert. Departments and names are generated from predefined lists.

### Adding real members in production

Add each eligible member in the admin panel's directory tab. It calls the backend route `POST /api/admin/institution/members`, which forwards the record to `POST /api/members` here. Nobody can register to vote until their institution ID and email are in this directory. Voter registration checks the directory, then sends a code to the member's email, so SMTP must be configured too (see [docker.md](../deployment/docker.md)).

For a bulk load, insert the rows as the application user in the `institution_db` database with the same columns as the table below. Keep `is_voter` at `0`.

## Database

The database and the `institution_members` table are created by MySQL on the first start of an empty data volume (`services/backend/migrations/000_institution_db.sh`), not by this service, which connects as the application user and has no root access. An existing volume is not touched. On start, `config/database.js` seeds the sample directory outside production if the table is empty (retry: up to 15 attempts, 3s apart, exits on failure). Table schema:

| Column           | Type         | Notes                     |
| ---------------- | ------------ | ------------------------- |
| `id`             | INT PK       | AUTO_INCREMENT            |
| `institution_id` | VARCHAR(20)  | UNIQUE, upper-cased       |
| `full_name`      | VARCHAR(100) |                           |
| `email`          | VARCHAR(120) | UNIQUE                    |
| `role`           | ENUM         | student, teacher, staff   |
| `department`     | VARCHAR(100) |                           |
| `year_level`     | VARCHAR(20)  | Nullable (teachers/staff) |
| `is_voter`       | BOOLEAN      | Default 0                 |
