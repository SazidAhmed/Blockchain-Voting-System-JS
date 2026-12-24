// Audit log hashes: HMAC round trip, tampering, removed rows, legacy rows,
// failed admin rows, the write queue. No MySQL: a fake pool mimics what the
// tables do to values. Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const { stubDb, loadBackend, fakeAuditPool } = require("./accounts-helpers");

process.env.NULLIFIER_SECRET = "test-nullifier-secret-0123456789abcdef0123";
stubDb({});
const AuditLogger = loadBackend("utils/auditLogger");
const AdminAuditLogger = loadBackend("utils/adminAuditLogger");

const plainSha = (text) => crypto.createHash("sha256").update(text).digest("hex");

async function seededAudit(pool = fakeAuditPool()) {
  const logger = new AuditLogger(pool);
  await logger.log({ type: "USER_LOGIN", category: "auth", userId: 7, ipAddress: "10.0.0.1", userAgent: "ua/1", targetType: "user", targetId: "ABC123", details: { b: 1, a: { z: [1, 2], y: "x" } }, severity: "info" });
  await logger.log({ type: "VOTE_CAST", category: "vote", userId: 7, ipAddress: "10.0.0.1", targetType: "election", targetId: 5, details: { success: true }, severity: "info" });
  await logger.log({ type: "LOGIN_FAILED", category: "auth", ipAddress: "10.0.0.2", severity: "warning" });
  return { pool, logger };
}

test("audit chain: an untouched chain verifies (JSON key order and time survive the round trip)", async () => {
  const { logger, pool } = await seededAudit();
  assert.ok(pool.tables.audit_logs.every((r) => r.log_hash.startsWith("v2:")));
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, true, result.reason);
  assert.strictEqual(result.checked, 3);
  assert.strictEqual(result.legacy, 0);
});

test("audit chain: changing any covered column is detected", async () => {
  const changes = {
    event_type: "VOTE_FAILED",
    event_category: "security",
    user_id: 8,
    ip_address: "10.9.9.9",
    user_agent: "other",
    target_type: "vote",
    target_id: "99",
    details: { b: 2 },
    severity: "critical",
    timestamp: new Date(2030, 0, 1, 12, 0, 0, 123),
  };
  for (const [column, value] of Object.entries(changes)) {
    const { logger, pool } = await seededAudit();
    pool.tables.audit_logs[1][column] = value;
    const result = await logger.verifyIntegrity();
    assert.strictEqual(result.valid, false, `${column} change must be detected`);
    assert.strictEqual(result.brokenAtId, 2, column);
  }
});

test("audit chain: a millisecond change in the timestamp is detected", async () => {
  const { logger, pool } = await seededAudit();
  const t = pool.tables.audit_logs[0].timestamp;
  pool.tables.audit_logs[0].timestamp = new Date(t.getTime() + 1);
  assert.strictEqual((await logger.verifyIntegrity()).valid, false);
});

test("audit chain: a row rewritten with a plain SHA-256 (no key) is rejected", async () => {
  const { logger, pool } = await seededAudit();
  pool.tables.audit_logs[2].log_hash = plainSha("anything");
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, false);
});

test("audit chain: a removed row in the middle breaks the chain", async () => {
  const { logger, pool } = await seededAudit();
  pool.tables.audit_logs.splice(1, 1);
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, false);
  assert.match(result.reason, /chain broken|removed/i);
});

test("audit chain: removed oldest rows are detected, rows checked batch by batch", async () => {
  const { logger, pool } = await seededAudit();
  pool.tables.audit_logs.shift();
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, false);
  assert.match(result.reason, /missing|removed/i);
});

test("audit chain: more rows than one batch still verify from the genesis row", async () => {
  const pool = fakeAuditPool();
  const logger = new AuditLogger(pool);
  for (let i = 0; i < 25; i++) await logger.log({ type: "E" + i, category: "auth" });
  // the batch size is 1000; force small batches through the fake's LIMIT
  const realQuery = pool.query;
  pool.query = (sql, params) => realQuery(sql, params && sql.includes("id > ?") ? [params[0], 10] : params);
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, true, result.reason);
  assert.strictEqual(result.checked, 25);
});

test("audit chain: legacy rows are counted, new rows after them verify", async () => {
  const pool = fakeAuditPool();
  const t = new Date(2024, 5, 1, 10, 0, 0, 0);
  pool.tables.audit_logs.push(
    { id: 1, event_type: "OLD1", event_category: "auth", user_id: null, ip_address: null, user_agent: null, target_type: null, target_id: null, details: null, severity: "info", previous_hash: null, log_hash: plainSha("1"), timestamp: t },
    { id: 2, event_type: "OLD2", event_category: "auth", user_id: null, ip_address: null, user_agent: null, target_type: null, target_id: null, details: null, severity: "info", previous_hash: plainSha("1"), log_hash: plainSha("2"), timestamp: t },
  );
  const logger = new AuditLogger(pool);
  await logger.log({ type: "NEW", category: "auth" });
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, true, result.reason);
  assert.strictEqual(result.legacy, 2);
  assert.match(result.reason, /predate/);
});

test("audit chain: a legacy-looking row after a protected row is tampering", async () => {
  const { logger, pool } = await seededAudit();
  pool.tables.audit_logs[2].log_hash = plainSha("downgraded");
  const result = await logger.verifyIntegrity();
  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.brokenAtId, 3);
});

test("audit writes: concurrent events from several logger instances never overlap", async () => {
  const pool = fakeAuditPool({ latencyTicks: 2 });
  const loggers = [new AuditLogger(pool), new AuditLogger(pool), new AuditLogger(pool)];
  const results = await Promise.all(
    Array.from({ length: 30 }, (_, i) => loggers[i % 3].log({ type: "E" + i, category: "vote" })),
  );
  assert.ok(results.every((r) => r.success), JSON.stringify(results.find((r) => !r.success)));
  assert.strictEqual(pool.state.overlaps, 0);
  assert.strictEqual(pool.tables.audit_logs.length, 30);
  assert.strictEqual((await loggers[0].verifyIntegrity()).valid, true);
});

test("audit writes: a deadlock is retried and the event is kept", async () => {
  const deadlock = () => Object.assign(new Error("Deadlock"), { code: "ER_LOCK_DEADLOCK" });
  const pool = fakeAuditPool({ failInsert: (n) => (n <= 2 ? deadlock() : null) });
  const result = await new AuditLogger(pool).log({ type: "X", category: "auth" });
  assert.strictEqual(result.success, true);
  assert.strictEqual(pool.tables.audit_logs.length, 1);
});

test("audit writes: after 3 deadlocks the event is dropped without throwing, and the queue keeps working", async () => {
  const deadlock = () => Object.assign(new Error("Deadlock"), { code: "ER_LOCK_DEADLOCK" });
  const pool = fakeAuditPool({ failInsert: (n) => (n <= 3 ? deadlock() : null) });
  const logger = new AuditLogger(pool);
  const first = await logger.log({ type: "X", category: "auth" });
  assert.strictEqual(first.success, false);
  assert.strictEqual(pool.state.inserts, 3);
  const second = await logger.log({ type: "Y", category: "auth" });
  assert.strictEqual(second.success, true);
});

test("audit writes: another database error is not retried", async () => {
  const pool = fakeAuditPool({ failInsert: () => Object.assign(new Error("boom"), { code: "ER_X" }) });
  const result = await new AuditLogger(pool).log({ type: "X", category: "auth" });
  assert.strictEqual(result.success, false);
  assert.strictEqual(pool.state.inserts, 1);
});

// ---- admin_audit_logs

async function adminRows() {
  const pool = fakeAuditPool();
  const admin = new AdminAuditLogger(pool);
  const okId = await admin.logAdminAction(1, "ELECTION_UPDATED", "election", 5, { title: "Dean's List 2025/26", nested: { b: 1, a: 2 } }, { ipAddress: "10.0.0.1", userAgent: "ua/1" });
  const failedId = await admin.logFailedAction(1, "ELECTION_DELETED", "election", 5, "HTTP 403: nope", { ipAddress: "10.0.0.1" });
  return { pool, admin, okId, failedId };
}

test("admin audit: a success row and a failed row verify, with the chain checked too", async () => {
  const { admin, okId, failedId, pool } = await adminRows();
  assert.ok(pool.tables.admin_audit_logs.every((r) => r.change_hash.startsWith("v2:")));
  for (const id of [okId, failedId]) {
    const result = await admin.verifyAuditIntegrity(id);
    assert.strictEqual(result.valid, true, result.reason);
  }
});

test("admin audit: a failed row (changes is NULL) answers instead of throwing", async () => {
  const { admin, failedId, pool } = await adminRows();
  assert.strictEqual(pool.tables.admin_audit_logs[1].changes, null);
  await assert.doesNotReject(admin.verifyAuditIntegrity(failedId));
});

test("admin audit: changing any covered column is detected", async () => {
  const changes = {
    admin_id: 2,
    action_type: "OTHER",
    resource_type: "user",
    resource_id: 6,
    changes: '{"title":"x"}',
    ip_address: "6.6.6.6",
    user_agent: "evil",
    metadata: { ipAddress: "6.6.6.6" },
    status: "failed",
    timestamp: new Date(2031, 1, 1),
  };
  for (const [column, value] of Object.entries(changes)) {
    const { admin, okId, pool } = await adminRows();
    pool.tables.admin_audit_logs[0][column] = value;
    const result = await admin.verifyAuditIntegrity(okId);
    assert.strictEqual(result.valid, false, `${column} change must be detected`);
    assert.match(result.reason, /mismatch/i, column);
  }
});

test("admin audit: the reason of a failed row is covered", async () => {
  const { admin, failedId, pool } = await adminRows();
  pool.tables.admin_audit_logs[1].reason = "HTTP 200: fine";
  assert.strictEqual((await admin.verifyAuditIntegrity(failedId)).valid, false);
});

test("admin audit: a plain SHA-256 stored next to the data is not accepted", async () => {
  const { admin, okId, pool } = await adminRows();
  const row = pool.tables.admin_audit_logs[0];
  row.change_hash = "v2:" + plainSha(row.changes);
  assert.strictEqual((await admin.verifyAuditIntegrity(okId)).valid, false);
});

test("admin audit: a row from before the change is reported as legacy (contract 9)", async () => {
  const { admin, okId, pool } = await adminRows();
  pool.tables.admin_audit_logs[0].change_hash = plainSha(pool.tables.admin_audit_logs[0].changes);
  const result = await admin.verifyAuditIntegrity(okId);
  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.legacy, true);
  assert.ok(result.reason);
});

test("admin audit: a broken audit_logs chain makes the answer invalid with a reason", async () => {
  const { admin, okId, pool } = await adminRows();
  const logger = new AuditLogger(pool);
  for (let i = 0; i < 3; i++) await logger.log({ type: "E" + i, category: "auth" });
  assert.strictEqual((await admin.verifyAuditIntegrity(okId)).valid, true);
  pool.tables.audit_logs.splice(1, 1);
  const result = await admin.verifyAuditIntegrity(okId);
  assert.strictEqual(result.valid, false);
  assert.match(result.reason, /audit_logs chain is broken/);
});

test("admin audit: unknown id", async () => {
  const { admin } = await adminRows();
  assert.deepStrictEqual(await admin.verifyAuditIntegrity(999), { valid: false, reason: "Log not found" });
});

// ---- admin_audit_logs chain

async function adminChain(n = 4) {
  const pool = fakeAuditPool();
  const admin = new AdminAuditLogger(pool);
  const ids = [];
  for (let i = 0; i < n; i++) {
    ids.push(
      i % 2
        ? await admin.logFailedAction(1, "ACT" + i, "election", 5, "HTTP 403", { ipAddress: "10.0.0.1" })
        : await admin.logAdminAction(1, "ACT" + i, "election", 5, { i }, { ipAddress: "10.0.0.1" }),
    );
  }
  return { pool, admin, ids };
}

test("admin chain: success and failed rows are linked and verify", async () => {
  const { pool, admin, ids } = await adminChain();
  const rows = pool.tables.admin_audit_logs;
  assert.strictEqual(rows[0].previous_hash, null);
  rows.slice(1).forEach((r, i) => assert.strictEqual(r.previous_hash, rows[i].change_hash));
  const result = await admin.verifyAuditIntegrity(ids[3]);
  assert.strictEqual(result.valid, true, result.reason);
});

test("admin chain: a removed row in the middle is detected", async () => {
  const { pool, admin, ids } = await adminChain();
  pool.tables.admin_audit_logs.splice(1, 1);
  const result = await admin.verifyAuditIntegrity(ids[3]);
  assert.strictEqual(result.valid, false);
  assert.match(result.reason, /admin_audit_logs chain is broken/);
  assert.match(result.chain.reason, /removed or changed/);
});

test("admin chain: removed oldest rows are detected", async () => {
  const { pool, admin, ids } = await adminChain();
  pool.tables.admin_audit_logs.shift();
  const result = await admin.verifyAuditIntegrity(ids[3]);
  assert.strictEqual(result.valid, false);
  assert.match(result.reason, /chain is broken/);
});

test("admin chain: a changed row is detected on that row and the chain stays tied to it", async () => {
  const { pool, admin, ids } = await adminChain();
  pool.tables.admin_audit_logs[1].reason = "HTTP 200: fine";
  assert.strictEqual((await admin.verifyAuditIntegrity(ids[1])).valid, false);
  // another row's check walks the whole chain and finds it too
  const other = await admin.verifyAuditIntegrity(ids[3]);
  assert.strictEqual(other.valid, false);
  assert.strictEqual(other.chain.brokenAtId, 2);
});

// A row as the code before the link wrote it: unlinked, hash without the link.
// The first row of a fresh table is exactly that.
async function oldStyleRow(id, action) {
  const scratch = fakeAuditPool();
  await new AdminAuditLogger(scratch).logAdminAction(1, action, "election", 5, { id }, { ipAddress: "10.0.0.1" });
  return { ...scratch.tables.admin_audit_logs[0], id };
}

test("admin chain: rows from before the link, then linked rows, verify", async () => {
  const pool = fakeAuditPool();
  pool.tables.admin_audit_logs.push(await oldStyleRow(1, "OLD1"), await oldStyleRow(2, "OLD2"));
  const admin = new AdminAuditLogger(pool);
  const newId = await admin.logAdminAction(1, "NEW", "election", 5, { a: 3 }, { ipAddress: "10.0.0.1" });
  const rows = pool.tables.admin_audit_logs;
  assert.strictEqual(rows[2].previous_hash, rows[1].change_hash);
  for (const id of [1, 2, newId]) {
    const result = await admin.verifyAuditIntegrity(id);
    assert.strictEqual(result.valid, true, result.reason);
  }
});

test("admin chain: an unlinked row after a linked row is tampering", async () => {
  const { pool, admin, ids } = await adminChain(2);
  const stray = await oldStyleRow(3, "STRAY");
  pool.tables.admin_audit_logs.push(stray);
  const result = await admin.verifyAuditIntegrity(ids[0]);
  assert.strictEqual(result.valid, false);
  assert.strictEqual(result.chain.brokenAtId, 3);
  assert.match(result.chain.reason, /tampering/);
});

test("admin chain: removing the rows before the first linked row is detected", async () => {
  const pool = fakeAuditPool();
  pool.tables.admin_audit_logs.push(await oldStyleRow(1, "OLD1"));
  const admin = new AdminAuditLogger(pool);
  const newId = await admin.logAdminAction(1, "NEW", "election", 5, {}, { ipAddress: "10.0.0.1" });
  pool.tables.admin_audit_logs.shift();
  const result = await admin.verifyAuditIntegrity(newId);
  assert.strictEqual(result.valid, false);
  assert.match(result.chain.reason, /missing|removed/);
});

test("admin chain: parallel writers from several logger instances make one chain", async () => {
  const pool = fakeAuditPool({ latencyTicks: 2 });
  const loggers = [new AdminAuditLogger(pool), new AdminAuditLogger(pool), new AdminAuditLogger(pool)];
  const audit = new AuditLogger(pool);
  const ids = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      i % 5 === 4
        ? audit.log({ type: "E" + i, category: "auth" }).then(() => 0)
        : i % 2
          ? loggers[i % 3].logFailedAction(1, "A" + i, "election", 5, "no", { ipAddress: "10.0.0.1" })
          : loggers[i % 3].logAdminAction(1, "A" + i, "election", 5, { i }, { ipAddress: "10.0.0.1" }),
    ),
  );
  assert.strictEqual(ids.filter((id) => id === -1).length, 0);
  assert.strictEqual(pool.state.overlaps, 0);
  const rows = pool.tables.admin_audit_logs;
  assert.strictEqual(rows.length, 24);
  rows.slice(1).forEach((r, i) => assert.strictEqual(r.previous_hash, rows[i].change_hash));
  assert.strictEqual((await loggers[0].verifyAuditIntegrity(rows[10].id)).valid, true);
});

test("admin chain: a write that fails answers -1 and never throws", async () => {
  const pool = fakeAuditPool();
  pool.getConnection = async () => {
    throw new Error("pool down");
  };
  const log = console.error;
  console.error = () => {};
  try {
    assert.strictEqual(await new AdminAuditLogger(pool).logAdminAction(1, "X", "election", 5, {}, {}), -1);
    assert.strictEqual(await new AdminAuditLogger(pool).logFailedAction(1, "X", "election", 5, "r", {}), -1);
  } finally {
    console.error = log;
  }
});
