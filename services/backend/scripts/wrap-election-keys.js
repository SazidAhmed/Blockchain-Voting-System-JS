#!/usr/bin/env node
// One-off migration: encrypt election private keys that are still stored as
// plaintext PEM in elections.tally_key, using TALLY_KEY_ENCRYPTION_KEY.
//
// Usage (inside the backend container or with the backend's env loaded):
//   node scripts/wrap-election-keys.js            # dry run
//   node scripts/wrap-election-keys.js --apply    # write changes
//
// Take a backup first. After this runs, keep TALLY_KEY_ENCRYPTION_KEY safe:
// without it no election can be tallied.
const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../../.env") });
const { pool } = require("../config/db");
const { wrapElectionKey, unwrapElectionKey, isWrapped } = require("../utils/electionKeys");

async function main() {
  const apply = process.argv.includes("--apply");
  const [rows] = await pool.query(
    "SELECT id, tally_key FROM elections WHERE tally_key IS NOT NULL",
  );
  const legacy = rows.filter((r) => !isWrapped(r.tally_key));
  console.log(`${rows.length} election key(s), ${legacy.length} still plaintext`);

  for (const row of legacy) {
    const wrapped = wrapElectionKey(row.tally_key);
    // Round-trip check before writing
    if (unwrapElectionKey(wrapped) !== row.tally_key) {
      throw new Error(`Round-trip check failed for election #${row.id}`);
    }
    if (apply) {
      await pool.query("UPDATE elections SET tally_key = ? WHERE id = ?", [wrapped, row.id]);
      console.log(`  wrapped key for election #${row.id}`);
    } else {
      console.log(`  would wrap key for election #${row.id}`);
    }
  }
  if (!apply && legacy.length > 0) console.log("Dry run only. Re-run with --apply.");
  await pool.end();
}

main().catch(async (err) => {
  console.error("FATAL:", err.message);
  await pool.end().catch(() => {});
  process.exit(1);
});
