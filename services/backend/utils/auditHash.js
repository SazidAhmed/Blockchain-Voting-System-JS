const crypto = require("crypto");

// Tamper-evident hashes for audit_logs and admin_audit_logs.
// HMAC-SHA256 keyed from NULLIFIER_SECRET with its own domain label, so a
// database writer without the secret cannot recompute a row's hash.
// New hashes carry the "v2:" prefix; rows without it are legacy.

const PREFIX = "v2:";
const KEY_LABEL = "audit-log-hmac:v1";

function deriveKey() {
  const secret = process.env.NULLIFIER_SECRET;
  if (!secret) throw new Error("NULLIFIER_SECRET is not configured");
  return crypto.createHmac("sha256", secret).update(KEY_LABEL).digest();
}

// MySQL re-formats JSON columns (key order, spaces), so hash a form that
// survives the round trip: normalised through JSON, keys sorted recursively.
function canonicalJson(value) {
  if (value === undefined || value === null) return null;
  const sort = (v) => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === "object") {
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, sort(v[k])]),
      );
    }
    return v;
  };
  return JSON.stringify(sort(JSON.parse(JSON.stringify(value))));
}

// mysql2 returns JSON columns parsed; text columns and some setups return strings
function parseJson(value) {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

// Wall-clock string with milliseconds, the exact text written to the
// TIMESTAMP(3) / DATETIME(3) column. mysql2 reads it back as a Date in the same
// local zone, so formatting the read-back Date gives the same text (also in the
// repeated hour at the end of daylight saving time).
function formatTime(value) {
  if (!(value instanceof Date)) return value == null ? null : String(value);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return (
    `${value.getFullYear()}-${p(value.getMonth() + 1)}-${p(value.getDate())} ` +
    `${p(value.getHours())}:${p(value.getMinutes())}:${p(value.getSeconds())}.${p(value.getMilliseconds(), 3)}`
  );
}

// fields: ordered values of every meaningful column; all scalars compare as
// strings so 5 and "5" (INT column vs request parameter) hash the same
function rowHash(table, fields) {
  const normalised = fields.map((v) => (v === null || v === undefined ? null : String(v)));
  const mac = crypto
    .createHmac("sha256", deriveKey())
    .update(JSON.stringify([table, ...normalised]))
    .digest("hex");
  return PREFIX + mac;
}

function isCurrentHash(hash) {
  return typeof hash === "string" && hash.startsWith(PREFIX);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = {
  canonicalJson,
  parseJson,
  formatTime,
  rowHash,
  isCurrentHash,
  safeEqual,
};
