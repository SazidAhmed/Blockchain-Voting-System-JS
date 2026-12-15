// Suspended accounts, password change and reset, run through the real auth
// middleware and users routes with an in-memory stand-in for MySQL.
// Run with: node --test tests/unit/
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { stubDb, loadBackend, backendRequire, fakeAuditPool, tick } = require("./accounts-helpers");

process.env.JWT_SECRET = "j".repeat(40);
process.env.NULLIFIER_SECRET = "n".repeat(40);
const realSetInterval = global.setInterval;
global.setInterval = (...args) => realSetInterval(...args).unref();

const jwt = backendRequire("jsonwebtoken");
const express = backendRequire("express");
const { hashPassword, comparePassword } = loadBackend("utils/password");

const users = new Map(); // id -> row
const otpRows = new Map(); // institution_id -> row
const revoked = new Set();
const audit = fakeAuditPool();
const byInstitution = (id) => [...users.values()].find((u) => u.institution_id === id);
const voterLike = (u) => u && !["admin", "board_member"].includes(u.role) && u.registration_status !== "suspended";

async function query(sql, params = []) {
  await tick();
  if (/FROM token_blacklist/.test(sql)) return [revoked.has(params[0]) ? [{ 1: 1 }] : []];
  if (/^INSERT INTO token_blacklist/.test(sql)) { revoked.add(params[0]); return [{ affectedRows: 1 }]; }
  if (/^SELECT registration_status, password_changed_at FROM users WHERE id/.test(sql)) {
    const u = users.get(params[0]);
    return [u ? [{ registration_status: u.registration_status, password_changed_at: u.password_changed_at }] : []];
  }
  if (/^SELECT institution_id, password FROM users WHERE id/.test(sql)) {
    const u = users.get(params[0]);
    return [u ? [{ institution_id: u.institution_id, password: u.password }] : []];
  }
  if (/^SELECT id, institution_id, username, role, email, public_key, created_at FROM users WHERE id/.test(sql)) {
    const u = users.get(params[0]);
    return [u ? [{ ...u, created_at: new Date(0) }] : []];
  }
  if (/^SELECT id, institution_id, username, role, email, password, public_key, registration_status FROM users WHERE institution_id/.test(sql)) {
    const u = byInstitution(params[0]);
    return [u ? [{ ...u }] : []];
  }
  if (/^SELECT username, email, role, registration_status FROM users WHERE institution_id/.test(sql)) {
    const u = byInstitution(params[0]);
    return [u ? [{ ...u }] : []];
  }
  if (/^SELECT id FROM users WHERE institution_id = \? AND role NOT IN/.test(sql)) {
    const u = byInstitution(params[0]);
    return [voterLike(u) ? [{ id: u.id }] : []];
  }
  if (/^SELECT id FROM users WHERE institution_id = \?$/.test(sql)) {
    const u = byInstitution(params[0]);
    return [u ? [{ id: u.id }] : []];
  }
  if (/^UPDATE users SET password = \?, password_changed_at = \?/.test(sql)) {
    const [password, changedAt, id] = params;
    const u = users.get(id);
    if (!u || (/role NOT IN/.test(sql) && !voterLike(u))) return [{ affectedRows: 0 }];
    Object.assign(u, { password, password_changed_at: changedAt });
    return [{ affectedRows: 1 }];
  }
  // otp_codes (same behaviour as in otp-service.test.js)
  if (/^SELECT created_at, verified, verified_at/.test(sql)) return [otpRows.has(params[0]) ? [{ ...otpRows.get(params[0]) }] : []];
  if (/^INSERT INTO otp_codes/.test(sql)) {
    const [institution_id, code, email, expires_at, created_at] = params;
    otpRows.set(institution_id, { code, email, expires_at, created_at, attempts: 0, verified: false, verified_at: null, verification_token_hash: null });
    return [{ affectedRows: 1 }];
  }
  if (/^SELECT code, expires_at/.test(sql)) return [otpRows.has(params[0]) ? [{ ...otpRows.get(params[0]) }] : []];
  if (/^DELETE FROM otp_codes WHERE institution_id = \?$/.test(sql)) return [{ affectedRows: otpRows.delete(params[0]) ? 1 : 0 }];
  if (/^UPDATE otp_codes SET attempts = attempts \+ 1/.test(sql)) {
    const row = otpRows.get(params[0]);
    if (row && row.attempts < params[1] && !row.verified) { row.attempts++; return [{ affectedRows: 1 }]; }
    return [{ affectedRows: 0 }];
  }
  if (/^UPDATE otp_codes SET verified = TRUE/.test(sql)) {
    const [verified_at, hash, id] = params;
    const row = otpRows.get(id);
    if (row && !row.verified) { Object.assign(row, { verified: true, verified_at, verification_token_hash: hash }); return [{ affectedRows: 1 }]; }
    return [{ affectedRows: 0 }];
  }
  if (/^DELETE FROM otp_codes WHERE institution_id = \? AND verified = TRUE/.test(sql)) {
    const [id, hash, after] = params;
    const row = otpRows.get(id);
    if (row && row.verified && row.verification_token_hash === hash && row.verified_at > after) { otpRows.delete(id); return [{ affectedRows: 1 }]; }
    return [{ affectedRows: 0 }];
  }
  return audit.query(sql, params);
}
stubDb({ query, getConnection: () => audit.getConnection() });

const otpService = loadBackend("services/otpService");
const emailService = loadBackend("services/emailService");
const mails = [];
emailService.sendOTPEmail = async (to, code, name, id, purpose) => { mails.push({ to, code, id, purpose }); };
const { auth } = loadBackend("middleware/auth");

let nextId = 1;
async function addUser(institution_id, role = "student", registration_status = "active") {
  const user = {
    id: nextId++, institution_id, username: institution_id, role, registration_status,
    email: `${institution_id.toLowerCase()}@uni.edu`, public_key: "k",
    password: await hashPassword("OldPass123"), password_changed_at: null,
  };
  users.set(user.id, user);
  return user;
}
const tokenFor = (user, extra = {}) =>
  jwt.sign({ id: user.id, role: user.role, jti: `jti-${Math.random()}`, ...extra }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });

const app = express();
app.use(express.json());
app.get("/guarded", auth, (req, res) => res.json({ ok: true }));
app.use("/api/users", loadBackend("routes/users"));
let server;
test.before(async () => {
  console.error = () => {};
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});
test.after(() => { server.close(); server.closeAllConnections(); });

const call = (method, p, body, token) =>
  fetch(`http://127.0.0.1:${server.address().port}${p}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-auth-token": token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
const settle = async () => { for (let i = 0; i < 20; i++) await tick(); };

test("auth middleware refuses a suspended user (403) and a missing user (401)", async () => {
  const active = await addUser("ACTIVE1");
  const suspended = await addUser("SUSP1", "student", "suspended");
  assert.strictEqual((await call("GET", "/guarded", null, tokenFor(active))).status, 200);
  const res = await call("GET", "/guarded", null, tokenFor(suspended));
  assert.strictEqual(res.status, 403);
  assert.match((await res.json()).message, /suspended/i);
  assert.strictEqual((await call("GET", "/guarded", null, tokenFor({ id: 9999, role: "student" }))).status, 401);
});

test("a suspended user cannot log in, even with the right password", async () => {
  await addUser("SUSP2", "student", "suspended");
  const right = await call("POST", "/api/users/login", { institutionId: "SUSP2", password: "OldPass123" });
  assert.strictEqual(right.status, 403);
  const wrong = await call("POST", "/api/users/login", { institutionId: "SUSP2", password: "Wrong1234" });
  assert.strictEqual(wrong.status, 400); // a stranger learns nothing about the state
});

test("a token issued before a password change is refused, a later one works", async () => {
  const user = await addUser("CHANGE1");
  const old = tokenFor(user, { iat: Math.floor(Date.now() / 1000) - 30 });
  const current = tokenFor(user);
  const bad = await call("POST", "/api/users/change-password", { currentPassword: "Wrong1234", newPassword: "NewPass123" }, current);
  assert.strictEqual(bad.status, 400);
  assert.strictEqual(user.password_changed_at, null);

  const ok = await call("POST", "/api/users/change-password", { currentPassword: "OldPass123", newPassword: "NewPass123" }, current);
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(await comparePassword("NewPass123", user.password), true);
  assert.ok(audit.tables.audit_logs.some((r) => r.event_type === "PASSWORD_CHANGED" && r.user_id === user.id));

  assert.strictEqual((await call("GET", "/guarded", null, old)).status, 401);
  assert.strictEqual((await call("GET", "/guarded", null, current)).status, 401); // this very session ended too
  const later = tokenFor(user, { iat: Math.floor(user.password_changed_at / 1000) + 1 });
  assert.strictEqual((await call("GET", "/guarded", null, later)).status, 200);
});

test("admin can change the password too, and a weak new password is refused", async () => {
  const admin = await addUser("ADMINCH", "admin");
  const weak = await call("POST", "/api/users/change-password", { currentPassword: "OldPass123", newPassword: "short" }, tokenFor(admin));
  assert.strictEqual(weak.status, 400);
  const ok = await call("POST", "/api/users/change-password", { currentPassword: "OldPass123", newPassword: "AdminNew123" }, tokenFor(admin));
  assert.strictEqual(ok.status, 200);
});

async function requestReset(id) {
  const res = await call("POST", "/api/users/password-reset/code", { institutionId: id });
  await settle();
  return { status: res.status, body: await res.json() };
}

test("a voter resets the password once; the same code does not work twice", async () => {
  const user = await addUser("RESET1");
  mails.length = 0;
  const first = await requestReset("RESET1");
  assert.strictEqual(first.status, 200);
  assert.strictEqual(mails.length, 1);
  assert.deepStrictEqual([mails[0].to, mails[0].purpose], [user.email, "reset"]);
  const code = mails[0].code;
  assert.match(code, /^\d{8}$/);
  assert.ok(otpRows.has("RESET:RESET1"));
  assert.ok(!otpRows.has("RESET1"), "the plain ID row (registration, new device) is not used");

  const old = tokenFor(user, { iat: Math.floor(Date.now() / 1000) - 30 });
  const done = await call("POST", "/api/users/password-reset", { institutionId: "reset1", code, newPassword: "BrandNew123" });
  assert.strictEqual(done.status, 200);
  assert.strictEqual(await comparePassword("BrandNew123", user.password), true);
  assert.ok(audit.tables.audit_logs.some((r) => r.event_type === "PASSWORD_RESET" && r.user_id === user.id));
  assert.strictEqual((await call("GET", "/guarded", null, old)).status, 401);

  const again = await call("POST", "/api/users/password-reset", { institutionId: "RESET1", code, newPassword: "Another123" });
  assert.strictEqual(again.status, 400);
  assert.strictEqual(await comparePassword("BrandNew123", user.password), true);
});

test("two simultaneous requests with the right code: exactly one wins", async () => {
  await addUser("RESET2");
  mails.length = 0;
  await requestReset("RESET2");
  const code = mails[0].code;
  const send = (pw) => call("POST", "/api/users/password-reset", { institutionId: "RESET2", code, newPassword: pw });
  const results = await Promise.all([send("FirstPass123"), send("SecondPass123")]);
  assert.deepStrictEqual(results.map((r) => r.status).sort(), [200, 400]);
});

test("admin, board, suspended and unknown accounts: same answer, no mail, no change", async () => {
  const admin = await addUser("ADMINRS", "admin");
  const board = await addUser("BOARDRS", "board_member");
  const suspended = await addUser("SUSPRS", "student", "suspended");
  await addUser("VOTERRS");
  mails.length = 0;
  const real = await requestReset("VOTERRS");
  assert.strictEqual(mails.length, 1);
  mails.length = 0;
  for (const id of ["ADMINRS", "BOARDRS", "SUSPRS", "NOBODY1"]) {
    const answer = await requestReset(id);
    assert.deepStrictEqual(answer, real, id);
    assert.ok(!otpRows.has(`RESET:${id}`), id);
  }
  assert.strictEqual(mails.length, 0);

  // Even a code planted for an admin cannot change the password
  const before = admin.password;
  await otpService.createOTP("RESET:ADMINRS", admin.email, 8);
  const planted = otpRows.get("RESET:ADMINRS").code;
  const res = await call("POST", "/api/users/password-reset", { institutionId: "ADMINRS", code: planted, newPassword: "Takeover123" });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(admin.password, before);
  assert.strictEqual(board.password_changed_at, null);
  assert.strictEqual(suspended.password_changed_at, null);
});

test("wrong reset guesses leave the new-device code alone", async () => {
  const user = await addUser("DEVICE1");
  const device = await otpService.createOTP("DEVICE1", user.email);
  mails.length = 0;
  await requestReset("DEVICE1");
  const resetCode = mails[0].code;
  assert.match(device.code, /^\d{6}$/, "new-device codes stay at 6 digits");
  assert.match(resetCode, /^\d{8}$/);
  const wrong = resetCode === "11111111" ? "22222222" : "11111111";
  for (let i = 0; i < 3; i++) {
    const res = await call("POST", "/api/users/password-reset", { institutionId: "DEVICE1", code: wrong, newPassword: "Guessed123" });
    assert.strictEqual(res.status, 400);
  }
  const late = await call("POST", "/api/users/password-reset", { institutionId: "DEVICE1", code: resetCode, newPassword: "Guessed123" });
  assert.strictEqual(late.status, 400, "three wrong guesses kill the reset code");
  assert.ok(!otpRows.has("RESET:DEVICE1"));
  assert.strictEqual(otpRows.get("DEVICE1").attempts, 0);

  // and guesses at the public /verify-otp for a registered ID never reach otp_codes
  for (let i = 0; i < 4; i++) {
    const res = await call("POST", "/api/users/verify-otp", { institutionId: "DEVICE1", code: "123456" });
    assert.strictEqual(res.status, 400);
  }
  assert.strictEqual(otpRows.get("DEVICE1").attempts, 0);
  assert.strictEqual((await otpService.verifyOTP("DEVICE1", device.code)).valid, true);
});
