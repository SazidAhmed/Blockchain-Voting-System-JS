// Election text is stored as typed (no escape() on input) and old rows are
// repaired by decoding exactly what validator.js produced.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const { backendRequire } = require("./accounts-helpers");

const backend = path.resolve(__dirname, "../../services/backend");
const { decodeValidatorEntities } = require(path.join(backend, "utils/htmlEntities"));
const { validationResult } = backendRequire("express-validator");
const { escape } = backendRequire("validator");
const validation = require(path.join(backend, "middleware/validation"));

async function runChains(chains, body, params = {}) {
  const req = { body, params, headers: {}, query: {} };
  // the last entry is the middleware that answers 400; the rest are the chains
  for (const chain of chains.slice(0, -1)) await chain.run(req);
  return { req, errors: validationResult(req).array() };
}

const TEXT = "Dean's List 2025/26 <Best> & \"Quoted\" back\\slash `tick`";

test("create: title, description and candidate text are stored exactly as typed", async () => {
  const body = {
    title: "Dean's List 2025/26",
    description: TEXT + " description",
    startDate: "2030-01-01T10:00:00Z",
    endDate: "2030-01-02T10:00:00Z",
    candidates: [
      { name: "O'Brien & Sons", description: TEXT },
      { name: "Zoë <b>", description: "a/b" },
    ],
  };
  const { req, errors } = await runChains(validation.validateCreateElection, structuredClone(body));
  assert.deepStrictEqual(errors, []);
  assert.strictEqual(req.body.title, "Dean's List 2025/26");
  assert.strictEqual(req.body.description, body.description);
  assert.strictEqual(req.body.candidates[0].name, "O'Brien & Sons");
  assert.strictEqual(req.body.candidates[0].description, TEXT);
  assert.strictEqual(req.body.candidates[1].name, "Zoë <b>");
});

test("update: text is stored exactly as typed, also after repeated saves", async () => {
  let body = {
    title: "Dean's List 2025/26",
    description: TEXT,
    startDate: "2030-01-01T10:00:00Z",
    endDate: "2030-01-02T10:00:00Z",
    candidates: [{ id: 1, name: "O'Brien", description: null }, { name: "A/B", description: "x & y" }],
  };
  for (let save = 0; save < 3; save++) {
    const { req, errors } = await runChains(validation.validateUpdateElection, structuredClone(body), { id: "5" });
    assert.deepStrictEqual(errors, []);
    body = req.body;
  }
  assert.strictEqual(body.title, "Dean's List 2025/26");
  assert.strictEqual(body.description, TEXT);
  assert.strictEqual(body.candidates[0].name, "O'Brien");
  assert.strictEqual(body.candidates[1].name, "A/B");
});

test("length rules still apply", async () => {
  const { errors } = await runChains(validation.validateCreateElection, {
    title: "abc",
    description: "short",
    startDate: "2030-01-01T10:00:00Z",
    endDate: "2030-01-02T10:00:00Z",
    candidates: [{ name: "a" }, { name: "b" }],
  });
  assert.ok(errors.some((e) => e.path === "title"));
  assert.ok(errors.some((e) => e.path === "description"));
});

test("decode: every entity validator.js writes is reversed", () => {
  assert.strictEqual(decodeValidatorEntities("&amp; &lt; &gt; &quot; &#x27; &#x2F; &#x5C; &#96;"), "& < > \" ' / \\ `");
});

test("decode: reverses validator.js escape() exactly, for text with every special character", () => {
  for (const text of [TEXT, "O'Brien", "a & b", "<<>>", "x/y\\z", "plain", ""]) {
    assert.strictEqual(decodeValidatorEntities(escape(text)), text);
  }
});

test("decode: text escaped several times by repeated edits is repaired", () => {
  assert.strictEqual(decodeValidatorEntities(escape(escape(escape("Dean's <List> 2025/26")))), "Dean's <List> 2025/26");
  assert.strictEqual(decodeValidatorEntities("O&amp;#x27;Brien"), "O'Brien");
});

test("decode: stops after 5 rounds", () => {
  let text = "'";
  for (let i = 0; i < 7; i++) text = escape(text);
  const decoded = decodeValidatorEntities(text);
  assert.notStrictEqual(decoded, "'");
  assert.strictEqual(decoded, escape(escape("'")));
});

test("decode: clean text, other entities and non-strings are left alone", () => {
  assert.strictEqual(decodeValidatorEntities("Dean's List 2025/26"), "Dean's List 2025/26");
  assert.strictEqual(decodeValidatorEntities("&copy; &#39; &nbsp; &foo;"), "&copy; &#39; &nbsp; &foo;");
  assert.strictEqual(decodeValidatorEntities(null), null);
  assert.strictEqual(decodeValidatorEntities(undefined), undefined);
});
