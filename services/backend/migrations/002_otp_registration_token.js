#!/usr/bin/env node
// Migration 002: bind OTP verification to the registering client.
//
// - otp_codes.verification_token_hash: SHA-256 of the single-use registration
//   token issued by POST /api/users/verify-otp and required by /register.
// - otp_codes.institution_id widened to VARCHAR(50) to match users.institution_id.
//
// Fresh installs already get both changes from 001_initial_schema.sql (the
// MySQL init only runs .sql files). This migration upgrades EXISTING
// databases: run `npm run migrate` in services/backend. It is written in JS so
// it can check information_schema and stay idempotent (MySQL 8.0 has no
// ADD COLUMN IF NOT EXISTS).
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
      "SELECT COLUMN_NAME, CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'otp_codes'",
    );
    const byName = Object.fromEntries(cols.map((c) => [c.COLUMN_NAME, c]));

    if (!byName.verification_token_hash) {
      await conn.query(
        "ALTER TABLE otp_codes ADD COLUMN verification_token_hash CHAR(64) NULL AFTER verified_at",
      );
      console.log("  added otp_codes.verification_token_hash");
    }
    if (byName.institution_id && Number(byName.institution_id.CHARACTER_MAXIMUM_LENGTH) < 50) {
      await conn.query("ALTER TABLE otp_codes MODIFY institution_id VARCHAR(50) NOT NULL");
      console.log("  widened otp_codes.institution_id to VARCHAR(50)");
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 002 failed:", err.message);
  process.exit(1);
});
