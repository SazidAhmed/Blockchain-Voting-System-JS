#!/usr/bin/env node
// Migration 007: link admin_audit_logs rows into a chain.
//
// Adds admin_audit_logs.previous_hash: the change_hash of the row before. A
// removed row then breaks the chain at the next row. Rows written before this
// keep previous_hash NULL and their old hash; they are accepted only before the
// first linked row, and nothing is rewritten.
//
// Fresh installs already get this from 001_initial_schema.sql. This migration
// upgrades EXISTING databases (npm run migrate). Idempotent.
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
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_audit_logs' AND COLUMN_NAME = 'previous_hash'`,
    );
    if (cols.length === 0) {
      await conn.query(
        "ALTER TABLE admin_audit_logs ADD COLUMN previous_hash VARCHAR(72) NULL COMMENT 'change_hash of the row before this one (NULL on rows written before the link)' AFTER change_hash",
      );
      console.log("  added admin_audit_logs.previous_hash");
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 007 failed:", err.message);
  process.exit(1);
});
