// OTP rules: 3 attempts (also with concurrent guesses), expiry, 60 s cooldown,
// single-use registration token. In-memory stand-in for the otp_codes table;
// every query yields to the event loop first so concurrent calls interleave.
// Run with: node --test "tests/unit/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const { stubDb, loadBackend, tick } = require("./accounts-helpers");

const rows = new Map();

async function query(sql, params = []) {
  await tick();
  if (/^SELECT created_at, verified, verified_at/.test(sql)) {
    return [rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : []];
  }
  if (/^INSERT INTO otp_codes/.test(sql)) {
    const [institution_id, code, email, expires_at, created_at] = params;
    rows.set(institution_id, { code, email, expires_at, created_at, attempts: 0, verified: false, verified_at: null, verification_token_hash: null });
    return [{ affectedRows: 1 }];
  }
  if (/^SELECT code, expires_at/.test(sql)) {
    return [rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : []];
  }
  if (/^DELETE FROM otp_codes WHERE institution_id = \?$/.test(sql)) {
    return [{ affectedRows: rows.delete(params[0]) ? 1 : 0 }];
  }
  if (/^UPDATE otp_codes SET attempts = attempts \+ 1/.test(sql)) {
    const row = rows.get(params[0]);
    if (row && row.attempts < params[1] && !row.verified) { row.attempts++; return [{ affectedRows: 1 }]; }
    return [{ affectedRows: 0 }];
  }
  if (/^UPDATE otp_codes SET verified = TRUE/.test(sql)) {
    const [verified_at, hash, institution] = params;
    const row = rows.get(institution);
    if (row && !row.verified) { Object.assign(row, { verified: true, verified_at, verification_token_hash: hash }); return [{ affectedRows: 1 }]; }
    return [{ affectedRows: 0 }];
  }
  if (/^SELECT verified, verified_at, verification_token_hash/.test(sql)) {
    return [rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : []];
  }
  if (/^DELETE FROM otp_codes WHERE institution_id = \? AND verified = TRUE/.test(sql)) {
    const [institution, hash, after] = params;
    const row = rows.get(institution);
    if (row && row.verified && row.verification_token_hash === hash && row.verified_at > after) { rows.delete(institution); return [{ affectedRows: 1 }]; }
    return [{ affectedRows: 0 }];
  }
  throw new Error(`fake otp pool: unexpected SQL ${sql}`);
}

stubDb({ query });
const otp = loadBackend("services/otpService");

const realNow = Date.now;
let clock;
test.beforeEach(() => {
  rows.clear();
  clock = 1_800_000_000_000;
  Date.now = () => clock;
});
test.afterEach(() => { Date.now = realNow; });

const EMAIL = "student@uni.edu";
const wrongCode = (code) => (code === "123456" ? "654321" : "123456");

test("a correct code verifies and returns a registration token", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  const result = await otp.verifyOTP("S1", code);
  assert.strictEqual(result.valid, true);
  assert.match(result.registrationToken, /^[0-9a-f]{64}$/);
});

test("the code is dead after 3 wrong guesses, even with the right code", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  for (let i = 0; i < 3; i++) assert.strictEqual((await otp.verifyOTP("S1", wrongCode(code))).valid, false);
  const result = await otp.verifyOTP("S1", code);
  assert.strictEqual(result.valid, false);
  assert.match(result.message, /too many|no verification code/i);
});

test("concurrent guesses cannot exceed the 3 attempts", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  const guesses = [...Array(9).fill(wrongCode(code)), code];
  const results = await Promise.all(guesses.map((g) => otp.verifyOTP("S1", g)));
  assert.ok(results.every((r) => !r.valid), "the correct code arrived after the attempts were used up");
});

test("an expired code is rejected and removed", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  clock += 10 * 60 * 1000 + 1;
  const result = await otp.verifyOTP("S1", code);
  assert.strictEqual(result.valid, false);
  assert.match(result.message, /expired/i);
  assert.strictEqual(rows.has("S1"), false);
});

test("a code still works just before it expires", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  clock += 10 * 60 * 1000 - 1;
  assert.strictEqual((await otp.verifyOTP("S1", code)).valid, true);
});

test("a new code cannot be requested within 60 seconds, but can after", async () => {
  await otp.createOTP("S1", EMAIL);
  clock += 30_000;
  await assert.rejects(otp.createOTP("S1", EMAIL), /wait 30 seconds/);
  clock += 30_001;
  await assert.doesNotReject(otp.createOTP("S1", EMAIL));
});

test("the registration token works once", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  const { registrationToken } = await otp.verifyOTP("S1", code);
  assert.strictEqual(await otp.isVerified("S1", "0".repeat(64)), false);
  assert.strictEqual(await otp.isVerified("S1", registrationToken), true);
  assert.strictEqual(await otp.consumeVerification("S1", "f".repeat(64)), false);
  const [first, second] = await Promise.all([
    otp.consumeVerification("S1", registrationToken),
    otp.consumeVerification("S1", registrationToken),
  ]);
  assert.deepStrictEqual([first, second].sort(), [false, true]);
  assert.strictEqual(await otp.isVerified("S1", registrationToken), false);
});

test("a used code cannot be verified a second time", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  assert.strictEqual((await otp.verifyOTP("S1", code)).valid, true);
  const again = await otp.verifyOTP("S1", code);
  assert.strictEqual(again.valid, false);
  assert.match(again.message, /already used/i);
});

test("the registration token expires after 15 minutes", async () => {
  const { code } = await otp.createOTP("S1", EMAIL);
  const { registrationToken } = await otp.verifyOTP("S1", code);
  clock += 15 * 60 * 1000 + 1;
  assert.strictEqual(await otp.isVerified("S1", registrationToken), false);
});
