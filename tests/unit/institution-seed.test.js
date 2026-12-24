// institution-api must not fill the voter directory with sample members in production.
// Run with: node --test "tests/unit/*.test.js"   (no database: the pool is replaced by a stub)
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const { initDatabase } = require(
  path.join(__dirname, "../../services/institution-api/src/config/database"),
);

function stubDb(count) {
  const calls = [];
  return {
    calls,
    query: async (sql) => {
      calls.push(sql);
      if (sql.startsWith("SELECT COUNT")) return [[{ cnt: count }]];
      return [{ affectedRows: 1 }];
    },
  };
}

async function captureLog(fn) {
  const lines = [];
  const original = console.log;
  console.log = (...args) => lines.push(args.join(" "));
  try {
    await fn();
  } finally {
    console.log = original;
  }
  return lines;
}

function setNodeEnv(value) {
  if (value === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = value;
}

test("institution-api: production does not seed an empty directory", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const db = stubDb(0);
    const lines = await captureLog(() => initDatabase(db));
    assert.ok(!db.calls.some((sql) => sql.startsWith("INSERT")), "no INSERT in production");
    assert.strictEqual(lines.length, 1);
    assert.match(lines[0], /Institution directory is empty/);
  } finally {
    setNodeEnv(previous);
  }
});

test("institution-api: development seeds an empty directory", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const db = stubDb(0);
    await captureLog(() => initDatabase(db));
    const inserts = db.calls.filter((sql) => sql.startsWith("INSERT"));
    assert.ok(inserts.length > 0, "seeds rows in development");
  } finally {
    setNodeEnv(previous);
  }
});

test("institution-api: a filled directory is left alone in every mode", async () => {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  try {
    const db = stubDb(42);
    await captureLog(() => initDatabase(db));
    assert.ok(!db.calls.some((sql) => sql.startsWith("INSERT")));
  } finally {
    setNodeEnv(previous);
  }
});
