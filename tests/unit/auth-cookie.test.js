// Which session cookie auth reads, and which one logout clears (contract 1).
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const { stubDb, loadBackend, backendRequire } = require("./accounts-helpers");

const jwt = backendRequire("jsonwebtoken");

process.env.JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789";
// Users 1 and 2 are active accounts; nothing is revoked
stubDb({
  query: async (sql, params) =>
    /FROM users WHERE id/.test(sql) && [1, 2].includes(params[0])
      ? [[{ registration_status: "active", password_changed_at: null }]]
      : [[]],
});
const { auth, sessionCookieName } = loadBackend("middleware/auth");

const sign = (role, id) => jwt.sign({ id, role }, process.env.JWT_SECRET, { algorithm: "HS256", expiresIn: "1h" });
const adminToken = sign("admin", 1);
const voterToken = sign("student", 2);

function fakeReq({ headers = {}, cookies = {} } = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { header: (name) => lower[name.toLowerCase()], cookies };
}

async function run(req) {
  const out = { status: null, user: null };
  const res = { status(code) { out.status = code; return this; }, json() { return this; } };
  await auth(req, res, () => { out.user = req.user; });
  return out;
}

test("voter app never takes the admin cookie, admin app never the voter cookie", async () => {
  const onlyAdmin = await run(fakeReq({ headers: { "x-client-app": "voter" }, cookies: { admin_token: adminToken } }));
  assert.strictEqual(onlyAdmin.status, 401);
  assert.strictEqual(onlyAdmin.user, null);

  const onlyVoter = await run(fakeReq({ headers: { "x-client-app": "admin" }, cookies: { voter_token: voterToken } }));
  assert.strictEqual(onlyVoter.status, 401);
  assert.strictEqual(onlyVoter.user, null);
});

test("with both cookies present each app gets its own", async () => {
  const cookies = { admin_token: adminToken, voter_token: voterToken };
  const voter = await run(fakeReq({ headers: { "x-client-app": "voter" }, cookies }));
  assert.strictEqual(voter.user.id, 2);
  const admin = await run(fakeReq({ headers: { "x-client-app": "admin" }, cookies }));
  assert.strictEqual(admin.user.id, 1);
});

test("the legacy token cookie is ignored when the app is known", async () => {
  const result = await run(fakeReq({ headers: { "x-client-app": "voter" }, cookies: { token: voterToken } }));
  assert.strictEqual(result.status, 401);
});

test("no header: curl scripts keep the old order (admin, voter, legacy)", async () => {
  const both = await run(fakeReq({ cookies: { admin_token: adminToken, voter_token: voterToken } }));
  assert.strictEqual(both.user.id, 1);
  const voterOnly = await run(fakeReq({ cookies: { voter_token: voterToken } }));
  assert.strictEqual(voterOnly.user.id, 2);
  const legacy = await run(fakeReq({ cookies: { token: voterToken } }));
  assert.strictEqual(legacy.user.id, 2);
});

test("an unknown header value counts as absent", async () => {
  for (const value of ["", "Voter", "ADMIN", "other", "voter,admin", "__proto__", "constructor"]) {
    const result = await run(fakeReq({ headers: { "x-client-app": value }, cookies: { admin_token: adminToken, voter_token: voterToken } }));
    assert.strictEqual(result.user?.id, 1, `value "${value}"`);
  }
});

test("x-auth-token and Authorization still work whatever the header says", async () => {
  const viaHeader = await run(fakeReq({ headers: { "x-client-app": "voter", "x-auth-token": adminToken } }));
  assert.strictEqual(viaHeader.user.id, 1);
  const viaBearer = await run(fakeReq({ headers: { "x-client-app": "admin", Authorization: `Bearer ${voterToken}` } }));
  assert.strictEqual(viaBearer.user.id, 2);
});

test("logout clears only the cookie of the calling app", () => {
  const admin = { role: "admin" };
  const student = { role: "student" };
  assert.strictEqual(sessionCookieName({ ...fakeReq({ headers: { "x-client-app": "voter" } }), user: admin }), "voter_token");
  assert.strictEqual(sessionCookieName({ ...fakeReq({ headers: { "x-client-app": "admin" } }), user: student }), "admin_token");
});

test("logout without a header clears the cookie for the user's role", () => {
  assert.strictEqual(sessionCookieName({ ...fakeReq(), user: { role: "admin" } }), "admin_token");
  assert.strictEqual(sessionCookieName({ ...fakeReq(), user: { role: "board_member" } }), "admin_token");
  assert.strictEqual(sessionCookieName({ ...fakeReq(), user: { role: "student" } }), "voter_token");
  assert.strictEqual(sessionCookieName({ ...fakeReq({ headers: { "x-client-app": "nope" } }), user: { role: "admin" } }), "admin_token");
});

test("the logout route clears exactly that one cookie", async () => {
  const router = loadBackend("routes/users");
  const layer = router.stack.find((l) => l.route?.path === "/logout");
  const handler = layer.route.stack[layer.route.stack.length - 1].handle;
  for (const [headers, role, expected] of [
    [{ "x-client-app": "voter" }, "admin", "voter_token"],
    [{ "x-client-app": "admin" }, "admin", "admin_token"],
    [{}, "student", "voter_token"],
  ]) {
    const cleared = [];
    const req = { ...fakeReq({ headers }), user: { role } };
    await handler(req, { clearCookie: (n) => cleared.push(n), json() {} });
    assert.deepStrictEqual(cleared, [expected]);
  }
});
