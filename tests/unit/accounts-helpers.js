// Shared test helpers for the backend account/audit/OTP tests (no MySQL).
const path = require("node:path");

const backend = path.resolve(__dirname, "../../services/backend");

// Packages installed in services/backend
const backendRequire = require("node:module").createRequire(path.join(backend, "package.json"));

// Make require("../config/db") return `pool` instead of opening a connection
function stubDb(pool) {
  const file = require.resolve(path.join(backend, "config/db"));
  require.cache[file] = {
    id: file,
    filename: file,
    loaded: true,
    exports: { pool },
  };
}

// Loads a backend module fresh, after the db stub is in place
function loadBackend(rel) {
  const file = require.resolve(path.join(backend, rel));
  delete require.cache[file];
  return require(file);
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Wall-clock text from mysql2's Date parameter or our formatted string -> Date,
// like reading a TIMESTAMP(3)/DATETIME(3) column back
function readTime(value) {
  if (value instanceof Date) return new Date(value.getTime());
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(?:\.(\d{1,3}))?$/.exec(value);
  if (!m) throw new Error(`unexpected time parameter: ${value}`);
  return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +(m[7] || 0));
}

// In-memory stand-in for the two audit tables. It mimics what MySQL does to
// values: JSON columns come back parsed with their keys re-ordered, times come
// back as Dates, INT columns as numbers.
function fakeAuditPool({ latencyTicks = 0, failInsert = null } = {}) {
  const tables = { audit_logs: [], admin_audit_logs: [] };
  const state = { active: 0, overlaps: 0, inserts: 0 };
  let nextAdminId = 1;

  const reorder = (value) => {
    if (Array.isArray(value)) return value.map(reorder);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).reverse().map((k) => [k, reorder(value[k])]));
    }
    return value;
  };
  const json = (text) => (text == null ? null : reorder(JSON.parse(text)));
  const copy = (row) => ({ ...row, timestamp: new Date(row.timestamp.getTime()) });

  async function run(sql, params = []) {
    for (let i = 0; i < latencyTicks; i++) await tick();
    if (/FOR UPDATE/.test(sql) && /FROM admin_audit_logs/.test(sql)) {
      const rows = tables.admin_audit_logs;
      return [rows.length ? [{ change_hash: rows[rows.length - 1].change_hash }] : []];
    }
    if (/FOR UPDATE/.test(sql)) {
      const rows = tables.audit_logs;
      return [rows.length ? [{ log_hash: rows[rows.length - 1].log_hash }] : []];
    }
    if (/INSERT INTO audit_logs/.test(sql)) {
      const failure = failInsert && failInsert(++state.inserts);
      if (failure) throw failure;
      const [event_type, event_category, user_id, ip_address, user_agent, target_type, target_id, details, severity, previous_hash, log_hash, timestamp] = params;
      tables.audit_logs.push({
        id: Math.max(0, ...tables.audit_logs.map((r) => r.id)) + 1, event_type, event_category, user_id, ip_address, user_agent,
        target_type, target_id, details: json(details), severity, previous_hash, log_hash,
        timestamp: readTime(timestamp),
      });
      return [{ insertId: tables.audit_logs.length }];
    }
    if (/FROM audit_logs WHERE id > \?/.test(sql)) {
      const [lastId, limit] = params;
      return [tables.audit_logs.filter((r) => r.id > lastId).slice(0, limit).map(copy)];
    }
    if (/INSERT INTO admin_audit_logs/.test(sql)) {
      const cols = /\(([^)]*)\)\s*VALUES/.exec(sql)[1].split(",").map((c) => c.trim());
      const row = Object.fromEntries(cols.map((c, i) => [c, params[i]]));
      nextAdminId = Math.max(nextAdminId, ...tables.admin_audit_logs.map((r) => r.id + 1));
      tables.admin_audit_logs.push({
        id: nextAdminId++, changes: null, reason: null, user_agent: null, previous_hash: null,
        ...row, metadata: json(row.metadata), timestamp: readTime(row.timestamp),
      });
      return [{ insertId: nextAdminId - 1 }];
    }
    if (/FROM admin_audit_logs WHERE id > \?/.test(sql)) {
      const [lastId, limit] = params;
      return [tables.admin_audit_logs.filter((r) => r.id > lastId).slice(0, limit).map(copy)];
    }
    if (/FROM admin_audit_logs WHERE id = \?/.test(sql)) {
      return [tables.admin_audit_logs.filter((r) => r.id === Number(params[0])).map(copy)];
    }
    throw new Error(`fake pool: unexpected SQL ${sql}`);
  }

  return {
    tables,
    state,
    query: run,
    async getConnection() {
      let open = false;
      return {
        query: run,
        async beginTransaction() {
          open = true;
          // Two overlapping "lock newest row, then insert" transactions deadlock
          if (++state.active > 1) {
            state.overlaps++;
            state.active--;
            open = false;
            throw Object.assign(new Error("Deadlock found"), { code: "ER_LOCK_DEADLOCK" });
          }
        },
        async commit() { if (open) { open = false; state.active--; } },
        async rollback() { if (open) { open = false; state.active--; } },
        release() {},
      };
    },
  };
}

module.exports = { stubDb, loadBackend, backendRequire, fakeAuditPool, tick };
