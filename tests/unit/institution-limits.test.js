// Directory form limits must match the institution_members column sizes.
// Run with: node --test "tests/unit/*.test.js"   (needs `npm ci` in services/backend)
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");

const { parseMember, LIMITS } = require(
  path.join(__dirname, "../../services/backend/routes/adminInstitution"),
);

const valid = () => ({
  institution_id: "STU00501",
  full_name: "Jane Doe",
  email: "jane@university.edu",
  role: "student",
  department: "Computer Science",
  year_level: "1st Year",
});

test("institution directory: limits match the column sizes", () => {
  assert.deepStrictEqual(LIMITS, {
    institution_id: 20,
    full_name: 100,
    email: 120,
    department: 100,
    year_level: 20,
  });
});

test("institution directory: values at the limit are accepted", () => {
  const body = {
    ...valid(),
    institution_id: "A".repeat(20),
    full_name: "N".repeat(100),
    email: `${"e".repeat(60)}@${"d".repeat(55)}.edu`,
    department: "D".repeat(100),
    year_level: "Y".repeat(20),
  };
  assert.strictEqual(body.email.length, 120);
  const { member, error } = parseMember(body, { requireId: true });
  assert.strictEqual(error, undefined);
  assert.strictEqual(member.institution_id.length, 20);
});

test("institution directory: one character over the limit gets a 400 message", () => {
  const cases = [
    [{ institution_id: "A".repeat(21) }, /Institution ID must be at most 20/],
    [{ full_name: "N".repeat(101) }, /Full name is required \(max 100/],
    [{ email: `${"e".repeat(60)}@${"d".repeat(56)}.edu` }, /Email is required \(max 120/],
    [{ department: "D".repeat(101) }, /Department is required \(max 100/],
    [{ year_level: "Y".repeat(21) }, /Year level must be at most 20/],
  ];
  for (const [change, message] of cases) {
    const { error } = parseMember({ ...valid(), ...change }, { requireId: true });
    assert.match(error, message, JSON.stringify(change).slice(0, 40));
  }
});
