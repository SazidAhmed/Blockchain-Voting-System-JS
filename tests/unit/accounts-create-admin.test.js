// scripts/create-admin.js: ID and password rules, duplicate refusal, hashing.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { backendRequire } = require("./accounts-helpers");

const backend = path.resolve(__dirname, "../../services/backend");
const { createAdmin, passwordProblem, readOptions } = require(path.join(backend, "scripts/create-admin"));
const { comparePassword } = require(path.join(backend, "utils/password"));
backendRequire("dotenv"); // fail early if backend packages are missing

function fakeConnection(existing = []) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/^SELECT/.test(sql)) return [existing];
      return [{ insertId: 42 }];
    },
  };
}

test("creates an admin with a generated password that follows the registration rule", async () => {
  const conn = fakeConnection();
  const admin = await createAdmin(conn, { id: " admin001 ", email: "a@uni.edu", name: "Admin" });
  assert.strictEqual(admin.generated, true);
  assert.strictEqual(passwordProblem(admin.password), null);
  const insert = conn.calls.find((c) => /^\s*INSERT INTO users/.test(c.sql));
  assert.match(insert.sql, /'admin'/);
  assert.strictEqual(insert.params[0], "ADMIN001");
  assert.notStrictEqual(insert.params[2], admin.password);
  assert.strictEqual(await comparePassword(admin.password, insert.params[2]), true);
  assert.ok(conn.calls.every((c) => !/DELETE|UPDATE|TRUNCATE|DROP/i.test(c.sql)));
});

test("uses the given password", async () => {
  const admin = await createAdmin(fakeConnection(), { id: "ADMIN002", email: "b@uni.edu", name: "B", password: "Secret123" });
  assert.strictEqual(admin.generated, false);
  assert.strictEqual(admin.password, "Secret123");
});

test("rejects a weak password, a bad ID and a bad email before touching the database", async () => {
  for (const options of [
    { id: "ADMIN001", email: "a@uni.edu", name: "A", password: "short1A" },
    { id: "ADMIN001", email: "a@uni.edu", name: "A", password: "alllowercase1" },
    { id: "ADMIN001", email: "a@uni.edu", name: "A", password: "NoDigitsHere" },
    { id: "../etc", email: "a@uni.edu", name: "A" },
    { id: "AB", email: "a@uni.edu", name: "A" },
    { id: "ADMIN001", email: "not-an-email", name: "A" },
  ]) {
    const conn = fakeConnection();
    await assert.rejects(createAdmin(conn, options));
    assert.strictEqual(conn.calls.length, 0);
  }
});

test("refuses when the ID or email already exists and writes nothing", async () => {
  const conn = fakeConnection([{ id: 1 }]);
  await assert.rejects(createAdmin(conn, { id: "ADMIN001", email: "a@uni.edu", name: "A" }), /already exists/);
  assert.ok(conn.calls.every((c) => /^SELECT/.test(c.sql)));
});

test("reads options from arguments or environment; the password only from the environment", () => {
  const options = readOptions(
    { ADMIN_ID: "ENV1", ADMIN_EMAIL: "env@uni.edu", ADMIN_NAME: "Env", ADMIN_PASSWORD: "Secret123" },
    ["--id", "ARG1", "--password", "Leaked123"],
  );
  assert.strictEqual(options.id, "ARG1");
  assert.strictEqual(options.email, "env@uni.edu");
  assert.strictEqual(options.password, "Secret123");
});
