#!/usr/bin/env node
// Migration 005: columns for the keyed audit hashes.
//
// - audit_logs.timestamp and admin_audit_logs.timestamp keep milliseconds
//   (TIMESTAMP(3) / DATETIME(3)); the hash covers them, and a column without
//   fractions could never match.
// - audit_logs.previous_hash / log_hash and admin_audit_logs.change_hash grow
//   to 72 characters for the "v2:" prefix of the HMAC-SHA256 hash.
//
// Fresh installs already get this from 001_initial_schema.sql. This migration
// upgrades EXISTING databases (npm run migrate). Rows written before it keep
// their old plain hashes and are reported as legacy by the integrity check.
// Idempotent.
require("dotenv").config();
const mysql = require("mysql2/promise");

async function main() {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "voting_db",
  });
  try {
    const [cols] = await conn.query(
      `SELECT TABLE_NAME, COLUMN_NAME, CHARACTER_MAXIMUM_LENGTH, DATETIME_PRECISION
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('audit_logs', 'admin_audit_logs')`,
    );
    const col = (table, name) =>
      cols.find((c) => c.TABLE_NAME === table && c.COLUMN_NAME === name);

    const changes = [
      ["audit_logs", "previous_hash", "VARCHAR(72) NULL COMMENT 'Hash of previous log entry'", "len"],
      ["audit_logs", "log_hash", "VARCHAR(72) NULL COMMENT 'v2:<HMAC-SHA256 hex> of this entry and previous_hash'", "len"],
      ["audit_logs", "timestamp", "TIMESTAMP(3) NULL DEFAULT CURRENT_TIMESTAMP(3)", "time"],
      ["admin_audit_logs", "change_hash", "VARCHAR(72) NULL COMMENT 'v2:<HMAC-SHA256 hex> of the whole row'", "len"],
      ["admin_audit_logs", "timestamp", "DATETIME(3) NOT NULL", "time"],
    ];
    for (const [table, name, definition, kind] of changes) {
      const current = col(table, name);
      if (!current) continue;
      const done =
        kind === "len"
          ? Number(current.CHARACTER_MAXIMUM_LENGTH) >= 72
          : Number(current.DATETIME_PRECISION) >= 3;
      if (done) continue;
      await conn.query(`ALTER TABLE \`${table}\` MODIFY \`${name}\` ${definition}`);
      console.log(`  changed ${table}.${name}`);
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 005 failed:", err.message);
  process.exit(1);
});
