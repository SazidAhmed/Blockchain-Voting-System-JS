#!/usr/bin/env node
// Migration 003: remove tables, a view and user columns that no code uses.
//
// - Tables: blind_tokens, threshold_key_shares, tally_partial_decryptions,
//   nodes, system_config (never read or written by the application) and
//   vote_receipts (written but never read; votes_meta holds the same values).
// - View: v_node_health (reads the nodes table).
// - users columns: pseudonym_id, encryption_public_key, mfa_enabled, mfa_secret.
//
// Fresh installs no longer create any of these (001_initial_schema.sql).
// This migration upgrades EXISTING databases: run `npm run migrate` in
// services/backend. It is idempotent. It deletes data in those tables and
// columns for good, so take a backup first (infra/scripts/docker-backup.sh).
require("dotenv").config();
const mysql = require("mysql2/promise");

// Children before the tables they reference
const TABLES = [
  "tally_partial_decryptions",
  "threshold_key_shares",
  "blind_tokens",
  "vote_receipts",
  "nodes",
  "system_config",
];
const USER_COLUMNS = [
  "pseudonym_id",
  "encryption_public_key",
  "mfa_enabled",
  "mfa_secret",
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
    await conn.query("DROP VIEW IF EXISTS v_node_health");
    for (const table of TABLES) {
      await conn.query(`DROP TABLE IF EXISTS \`${table}\``);
    }
    console.log(`  dropped unused tables: ${TABLES.join(", ")}`);

    // MySQL 8.0 has no DROP COLUMN IF EXISTS
    const [cols] = await conn.query(
      "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users'",
    );
    const existing = new Set(cols.map((c) => c.COLUMN_NAME));
    for (const column of USER_COLUMNS) {
      if (existing.has(column)) {
        await conn.query(`ALTER TABLE users DROP COLUMN \`${column}\``);
        console.log(`  dropped users.${column}`);
      }
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 003 failed:", err.message);
  process.exit(1);
});
