#!/usr/bin/env node
// Migration 004: repair election text that was HTML-escaped on input.
//
// The create/update validators ran express-validator's escape() on election
// title and description and on candidate name and description, and the Vue
// apps escape on output as well, so "O'Brien" was shown as "O&#x27;Brien" and
// grew worse with every edit. The validators no longer escape; this migration
// decodes the rows already saved (repeatedly, because edited rows were escaped
// several times). It runs once (npm run migrate records it).
// Text that really contained "&amp;" or similar before escaping cannot be told
// apart and is decoded too.
require("dotenv").config();
const mysql = require("mysql2/promise");
const { decodeValidatorEntities } = require("../utils/htmlEntities");

const TARGETS = [
  { table: "elections", columns: ["title", "description"] },
  { table: "candidates", columns: ["name", "description"] },
];

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "voting_db",
  });
  try {
    for (const { table, columns } of TARGETS) {
      const [rows] = await conn.query(
        `SELECT id, ${columns.map((c) => `\`${c}\``).join(", ")} FROM \`${table}\``,
      );
      let changed = 0;
      for (const row of rows) {
        const updates = columns.filter(
          (c) => decodeValidatorEntities(row[c]) !== row[c],
        );
        if (updates.length === 0) continue;
        await conn.query(
          `UPDATE \`${table}\` SET ${updates.map((c) => `\`${c}\` = ?`).join(", ")} WHERE id = ?`,
          [...updates.map((c) => decodeValidatorEntities(row[c])), row.id],
        );
        changed++;
      }
      console.log(`  ${table}: decoded ${changed} row(s)`);
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 004 failed:", err.message);
  process.exit(1);
});
