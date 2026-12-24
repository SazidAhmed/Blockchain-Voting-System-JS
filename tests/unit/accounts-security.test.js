// CSRF, admin access, per-account limiter keys, the directory lookup ceiling,
// signing-key replacement and registration, run through the real middleware and
// users routes with a stand-in MySQL and institutional directory.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const http = require("node:http");
const { stubDb, loadBackend, backendRequire, fakeAuditPool } = require("./accounts-helpers");

process.env.JWT_SECRET = "j".repeat(40);
process.env.NULLIFIER_SECRET = "n".repeat(40);
delete process.env.RATE_LIMIT_LOOKUP_MAX;
const realSetInterval = global.setInterval;
global.setInterval = (...args) => realSetInterval(...args).unref();

const jwt = backendRequire("jsonwebtoken");
const express = backendRequire("express");

// Every ID exists in the directory, as a student
const directory = http.createServer((req, res) => {
  const institutionId = req.url.split("/")[3];
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ institutionId, fullName: "Test Member", email: `${institutionId}@uni.edu`, role: "student" }));
});

const users = new Map(); // id -> row
const otpRows = new Map(); // institution_id -> row
const audit = fakeAuditPool();
const byInstitution = (id) => [...users.values()].find((u) => u.institution_id === id);

async function query(sql, params = []) {
  if (/FROM token_blacklist/.test(sql)) return [[]];
  if (/^SELECT registration_status, password_changed_at FROM users/.test(sql)) {
    return [users.has(params[0]) ? [{ registration_status: "active", password_changed_at: null }] : []];
  }
  if (/^SELECT institution_id, password FROM users/.test(sql)) return [users.has(params[0]) ? [{ ...users.get(params[0]) }] : []];
  if (/^SELECT .* FROM users WHERE institution_id/.test(sql)) {
    const u = byInstitution(params[0]);
    return [u ? [{ ...u }] : []];
  }
  if (/^UPDATE users SET public_key/.test(sql)) {
    users.get(params[1]).public_key = params[0];
    return [{ affectedRows: 1 }];
  }
  if (/^INSERT INTO users/.test(sql)) {
    const [institution_id, username, password, role, email, public_key] = params;
    const id = users.size + 1;
    users.set(id, { id, institution_id, username, password, role, email, public_key });
    return [{ insertId: id }];
  }
  if (/FROM elections/.test(sql)) return [[]];
  if (/^SELECT .* FROM otp_codes/.test(sql)) return [otpRows.has(params[0]) ? [{ ...otpRows.get(params[0]) }] : []];
  if (/^INSERT INTO otp_codes/.test(sql)) {
    const [institution_id, code, email, expires_at, created_at] = params;
    otpRows.set(institution_id, { code, email, expires_at, created_at, attempts: 0, verified: false });
    return [{ affectedRows: 1 }];
  }
  if (/^UPDATE otp_codes SET attempts/.test(sql)) {
    otpRows.get(params[0]).attempts++;
    return [{ affectedRows: 1 }];
  }
  if (/^UPDATE otp_codes SET verified = TRUE/.test(sql)) {
    const [verified_at, verification_token_hash, id] = params;
    Object.assign(otpRows.get(id), { verified: true, verified_at, verification_token_hash });
    return [{ affectedRows: 1 }];
  }
  if (/^DELETE FROM otp_codes WHERE institution_id = \? AND verified/.test(sql)) {
    const match = otpRows.get(params[0])?.verification_token_hash === params[1];
    if (match) otpRows.delete(params[0]);
    return [{ affectedRows: match ? 1 : 0 }];
  }
  return audit.query(sql, params);
}
stubDb({ query, getConnection: () => audit.getConnection() });

let server;
let otpService;
let hashPassword;
test.before(async () => {
  console.error = () => {};
  await new Promise((resolve) => directory.listen(0, "127.0.0.1", resolve));
  process.env.INSTITUTION_API_URL = `http://127.0.0.1:${directory.address().port}`;
  otpService = loadBackend("services/otpService");
  ({ hashPassword } = loadBackend("utils/password"));
  const { auth, adminAuth } = loadBackend("middleware/auth");
  const app = express();
  app.use(express.json());
  app.get("/admin-only", auth, adminAuth, (req, res) => res.json({ ok: true }));
  app.use("/api/users", loadBackend("routes/users"));
  server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
});
test.after(() => {
  for (const s of [server, directory]) { s.close(); s.closeAllConnections(); }
});

const call = (method, path, body, token) =>
  fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(token ? { "x-auth-token": token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });

async function addUser(institution_id, role = "student") {
  const id = users.size + 1;
  users.set(id, { id, institution_id, username: institution_id, role, email: `${institution_id}@uni.edu`, public_key: "old-key", password: await hashPassword("OldPass123") });
  return users.get(id);
}
const tokenFor = (user, secret = process.env.JWT_SECRET) =>
  jwt.sign({ id: user.id, role: user.role }, secret, { algorithm: "HS256", expiresIn: "1h" });
const newKey = () =>
  crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ type: "spki", format: "der" }).toString("base64");

function csrfAllows(path, { cookie, header } = {}) {
  const { csrfProtection } = loadBackend("middleware/csrf");
  let passed = false;
  let status = null;
  const res = { status(code) { status = code; return this; }, json() { return this; } };
  csrfProtection(
    { method: "POST", path, cookies: cookie ? { "csrf-token": cookie } : {}, headers: header ? { "x-csrf-token": header } : {} },
    res,
    () => { passed = true; },
  );
  assert.strictEqual(status, passed ? null : 403);
  return passed;
}

test("CSRF: a missing or mismatched token is refused, a matching one passes", () => {
  const path = "/api/users/change-password";
  assert.strictEqual(csrfAllows(path), false);
  assert.strictEqual(csrfAllows(path, { cookie: "a" }), false);
  assert.strictEqual(csrfAllows(path, { header: "a" }), false);
  assert.strictEqual(csrfAllows(path, { cookie: "a", header: "b" }), false);
  assert.strictEqual(csrfAllows(path, { cookie: "a", header: "a" }), true);
});

test("CSRF: the public code and reset routes work from a fresh browser", () => {
  for (const route of ["send-otp", "password-reset/code", "password-reset"]) {
    assert.strictEqual(csrfAllows(`/api/users/${route}`), true, route);
  }
});

test("admin routes: admin passes, voter 403, forged and unsigned tokens 401", async () => {
  const admin = await addUser("ADMIN1", "admin");
  const voter = await addUser("VOTER1");
  const status = async (token) => (await call("GET", "/admin-only", null, token)).status;
  assert.strictEqual(await status(tokenFor(admin)), 200);
  assert.strictEqual(await status(tokenFor(voter)), 403);
  assert.strictEqual(await status(tokenFor(admin, "x".repeat(40))), 401);
  const unsigned = jwt.sign({ id: admin.id, role: "admin" }, null, { algorithm: "none" });
  assert.strictEqual(await status(unsigned), 401);
});

test("one account's failed logins do not block another behind the same address", async () => {
  await addUser("NEIGHBOUR");
  const login = async (institutionId, password) =>
    (await call("POST", "/api/users/login", { institutionId, password })).status;
  let status;
  for (let i = 0; i < 31; i++) status = await login("GUESSED", "Wrong1234");
  assert.strictEqual(status, 429);
  assert.strictEqual(await login("NEIGHBOUR", "OldPass123"), 200);
});

test("150 directory lookups from one address all get through", async () => {
  for (let i = 0; i < 150; i++) {
    const res = await call("GET", `/api/users/institution-lookup/STU${i}`);
    assert.strictEqual(res.status, 200, `lookup ${i + 1}`);
    await res.arrayBuffer();
  }
});

test("the signing key is replaced only with the right password and code", async () => {
  const user = await addUser("KEY1");
  const { code } = await otpService.createOTP("KEY1", user.email);
  const publicKey = newKey();
  const put = async (password, sent) =>
    (await call("PUT", "/api/users/me/signing-key", { password, code: sent, publicKey }, tokenFor(user))).status;

  assert.strictEqual(await put("Wrong1234", code), 400);
  assert.strictEqual(user.public_key, "old-key");
  assert.strictEqual(await put("OldPass123", code === "11111111" ? "22222222" : "11111111"), 400);
  assert.strictEqual(user.public_key, "old-key");
  assert.strictEqual(await put("OldPass123", code), 200);
  assert.strictEqual(user.public_key, publicKey);
});

async function verifiedToken(institutionId) {
  const { code } = await otpService.createOTP(institutionId, `${institutionId}@uni.edu`);
  return (await otpService.verifyOTP(institutionId, code)).registrationToken;
}
const register = (institutionId, extra) =>
  call("POST", "/api/users/register", { institutionId, password: "GoodPass123", publicKey: newKey(), ...extra });

test("registration needs the token from the email verification", async () => {
  await verifiedToken("NEW1");
  assert.strictEqual((await register("NEW1")).status, 403);
  assert.strictEqual((await register("NEW1", { registrationToken: "0".repeat(64) })).status, 403);
  assert.strictEqual(byInstitution("NEW1"), undefined);
});

test("the role comes from the directory, not from the request", async () => {
  const registrationToken = await verifiedToken("NEW2");
  const res = await register("NEW2", { registrationToken, role: "admin" });
  assert.strictEqual(res.status, 201);
  assert.strictEqual(byInstitution("NEW2").role, "student");
});

test("a 300-character password is refused at registration", async () => {
  const registrationToken = await verifiedToken("NEW3");
  const res = await register("NEW3", { registrationToken, password: `Aa1${"x".repeat(297)}` });
  assert.strictEqual(res.status, 400);
  assert.strictEqual(byInstitution("NEW3"), undefined);
});
