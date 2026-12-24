// migrate:status must show applied .sql and .js migrations as applied.
// Run with: node --test "tests/unit/*.test.js"   (needs `npm ci` in services/backend; no database: stubbed)
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const MigrationRunner = require(
  path.join(__dirname, "../../services/backend/scripts/migrate.js"),
);

test("migrate status: .js and .sql migrations recorded as applied show as applied", async () => {
  const runner = new MigrationRunner();
  const applied = new Set([
    "001_initial_schema",
    "002_otp_registration_token",
    "003_drop_unused_schema",
    "004_decode_escaped_text",
    "005_audit_hmac_columns",
  ]);
  runner.connect = async () => {};
  runner.disconnect = async () => {};
  runner.connection = {
    query: async (_sql, params) => [applied.has(params[0]) ? [{ id: 1 }] : []],
  };

  const lines = [];
  const log = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await runner.status();
  } finally {
    console.log = log;
  }

  const js = lines.find((l) => l.endsWith("005_audit_hmac_columns"));
  assert.ok(js, "the .js migration is listed");
  assert.match(js, /✓ Applied/);
  const sql = lines.find((l) => l.endsWith("001_initial_schema"));
  assert.match(sql, /✓ Applied/);
  assert.ok(!lines.some((l) => /Pending/.test(l) && applied.has(l.split("  ").pop())));
});
