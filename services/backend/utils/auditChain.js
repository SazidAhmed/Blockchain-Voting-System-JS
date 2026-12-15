const { safeEqual } = require("./auditHash");

// Shared by audit_logs and admin_audit_logs: every row stores the hash of the
// row before it, rows are written one at a time, and the whole chain is checked
// from the oldest row.

const MAX_DEADLOCK_RETRIES = 3;
// A request waits at most this long for its audit row; the write itself
// stays queued and still completes
const MAX_REQUEST_WAIT_MS = 2000;
const VERIFY_BATCH_SIZE = 1000;

// One backend process: writes from every logger instance and both tables go
// through this queue, one at a time. Concurrent "lock the newest row, then
// insert" transactions deadlock, and a deadlock used to drop the event.
let writeQueue = Promise.resolve();

function enqueue(task) {
  const run = writeQueue.then(task);
  writeQueue = run.catch(() => {});
  return run;
}

// build(previousHash) -> { sql, params, extra }: the INSERT for the new row,
// given the hash of the newest row (null for the first row)
async function insertChained(pool, table, hashColumn, build) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    try {
      const [last] = await connection.query(
        `SELECT ${hashColumn} FROM ${table} ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      );
      const { sql, params, extra } = build(last.length > 0 ? last[0][hashColumn] : null);
      const [result] = await connection.query(sql, params);
      await connection.commit();
      return { success: true, insertId: result?.insertId, ...extra };
    } catch (txError) {
      await connection.rollback().catch(() => {});
      throw txError;
    }
  } finally {
    connection.release();
  }
}

// Never rejects: an audit failure must not break the request.
// onFailure(error) is called when the row could not be written.
async function writeChained(pool, table, hashColumn, build, onFailure) {
  const done = enqueue(async () => {
    for (let attempt = 1; ; attempt++) {
      try {
        return await insertChained(pool, table, hashColumn, build);
      } catch (error) {
        if (error.code !== "ER_LOCK_DEADLOCK" || attempt >= MAX_DEADLOCK_RETRIES) {
          throw error;
        }
      }
    }
  }).catch((error) => {
    onFailure(error);
    return { success: false, error: error.message };
  });

  let timer;
  const waited = new Promise((resolve) => {
    timer = setTimeout(
      () => resolve({ success: false, queued: true }),
      MAX_REQUEST_WAIT_MS,
    );
    timer.unref?.();
  });
  try {
    return await Promise.race([done, waited]);
  } finally {
    clearTimeout(timer);
  }
}

// Walks the table oldest to newest, in batches by id.
// - isProtected(row): the row carries a link and a keyed hash. Other rows are
//   legacy: accepted only before the first protected row, because a legacy-
//   looking row after a protected one is tampering.
// - rowMatches(row): the row's hash is right for its columns and link.
// Removing the newest rows cannot be detected: nothing after them points back.
async function verifyChain(pool, { table, columns, hashColumn, isProtected, rowMatches }) {
  let lastId = 0;
  let previous = null;
  let seenProtected = false;
  let checked = 0;
  let legacy = 0;

  const fail = (id, reason) => ({ valid: false, reason, brokenAtId: id, checked, legacy });

  for (;;) {
    const [rows] = await pool.query(
      `SELECT ${columns} FROM ${table} WHERE id > ? ORDER BY id ASC LIMIT ?`,
      [lastId, VERIFY_BATCH_SIZE],
    );
    if (rows.length === 0) break;

    for (const row of rows) {
      checked++;
      if (!isProtected(row)) {
        if (seenProtected) {
          return fail(row.id, `Row #${row.id} has no HMAC link after protected rows - tampering`);
        }
        legacy++;
      } else {
        if (previous === null) {
          if (row.previous_hash !== null) {
            return fail(row.id, `Row #${row.id} points to an earlier row that is missing - rows were removed`);
          }
        } else if (
          row.previous_hash === null ||
          !safeEqual(row.previous_hash, previous[hashColumn])
        ) {
          return fail(row.id, `Chain broken at row #${row.id}: the row before it was removed or changed`);
        }
        if (!rowMatches(row)) {
          return fail(row.id, `Row #${row.id} does not match its hash - tampering`);
        }
        seenProtected = true;
      }
      previous = row;
      lastId = row.id;
    }
  }

  return { valid: true, checked, legacy };
}

module.exports = { writeChained, verifyChain };
