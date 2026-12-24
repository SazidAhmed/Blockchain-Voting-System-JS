#!/usr/bin/env node
// Migration 008: users.email widened to VARCHAR(120), the length the
// institutional directory allows. A longer address could not register.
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
    const [[email]] = await conn.query(
      `SELECT CHARACTER_MAXIMUM_LENGTH
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'email'`,
    );
    if (email && Number(email.CHARACTER_MAXIMUM_LENGTH) < 120) {
      // MODIFY keeps the UNIQUE index; naming UNIQUE here would add a second one
      await conn.query("ALTER TABLE users MODIFY email VARCHAR(120) NOT NULL");
      console.log("  widened users.email to VARCHAR(120)");
    }
  } finally {
    await conn.end();
  }
}

main().catch((err) => {
  console.error("Migration 008 failed:", err.message);
  process.exit(1);
});
