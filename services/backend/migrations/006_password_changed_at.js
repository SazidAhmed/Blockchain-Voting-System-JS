#!/usr/bin/env node
// Migration 006: password change and reset.
//
// - users.password_changed_at (BIGINT milliseconds, NULL until the first
//   change): the auth middleware refuses sessions issued before it.
// - otp_codes.institution_id widened to VARCHAR(64) so the key RESET:<ID> of a
//   password reset code (6 + up to 50 characters) fits next to the plain ID
//   used by registration and new-device codes.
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
      `SELECT TABLE_NAME, COLUMN_NAME, CHARACTER_MAXIMUM_LENGTH
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('users', 'otp_codes')`,
    );
    const col = (table, name) =>
      cols.find((c) => c.TABLE_NAME === table && c.COLUMN_NAME === name);

    if (!col("users", "password_changed_at")) {
      await conn.query(
        "ALTER TABLE users ADD COLUMN password_changed_at BIGINT NULL AFTER last_login",
      );
      console.log("  added users.password_changed_at");
    }

    const otpId = col("otp_codes", "institution_id");
    if (otpId && Number(otpId.CHARACTER_MAXIMUM_LENGTH) < 64) {
      await conn.query(
        "ALTER TABLE otp_codes MODIFY institution_id VARCHAR(64) NOT NULL",
      );
      console.log("  widened otp_codes.institution_id to VARCHAR(64)");
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 006 failed:", err.message);
  process.exit(1);
});
