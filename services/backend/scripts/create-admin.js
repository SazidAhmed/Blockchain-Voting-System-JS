#!/usr/bin/env node
/**
 * Create an admin account. Safe for production: deletes nothing and refuses
 * to touch an existing ID or email.
 *
 *   ADMIN_ID=ADMIN001 ADMIN_EMAIL=admin@university.edu [ADMIN_NAME="Admin User"] \
 *     [ADMIN_PASSWORD=...] npm run admin:create
 *   node scripts/create-admin.js --id ADMIN001 --email admin@university.edu [--name "Admin User"]
 *
 * The password is read only from ADMIN_PASSWORD (an argument would end up in
 * the shell history and process list). Without one a random password is
 * generated and printed once.
 */

const crypto = require("crypto");
const mysql = require("mysql2/promise");
require("dotenv").config();
const { normalizeInstitutionId } = require("../utils/institutionId");
const { hashPassword } = require("../utils/password");

// Same rule as validateRegistration
function passwordProblem(password) {
  if (typeof password !== "string" || password.length < 8) {
    return "Password must be at least 8 characters";
  }
  if (password.length > 255) {
    return "Password too long";
  }
  if (!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/.test(password)) {
    return "Password must contain uppercase, lowercase, and number";
  }
  return null;
}

function generatePassword() {
  // base64url may lack a digit or a letter case; keep drawing until the rule holds
  for (;;) {
    const candidate = crypto.randomBytes(15).toString("base64url");
    if (!passwordProblem(candidate)) return candidate;
  }
}

function readOptions(env, argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const match = /^--(id|email|name)$/.exec(argv[i]);
    if (match) args[match[1]] = argv[++i];
  }
  return {
    id: args.id ?? env.ADMIN_ID,
    email: args.email ?? env.ADMIN_EMAIL,
    name: args.name ?? env.ADMIN_NAME ?? "Administrator",
    password: env.ADMIN_PASSWORD,
  };
}

async function createAdmin(connection, options) {
  const institutionId = normalizeInstitutionId(options.id);
  if (!institutionId) {
    throw new Error(
      "ADMIN_ID must be 3-50 characters: letters, numbers, hyphens, underscores",
    );
  }
  const email = typeof options.email === "string" ? options.email.trim() : "";
  if (email.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("ADMIN_EMAIL must be a valid email address (max 120 characters)");
  }
  const name = String(options.name || "").trim();
  if (!name || name.length > 100) {
    throw new Error("ADMIN_NAME must be 1-100 characters");
  }

  const generated = !options.password;
  const password = generated ? generatePassword() : options.password;
  const problem = passwordProblem(password);
  if (problem) throw new Error(`ADMIN_PASSWORD: ${problem}`);

  const [existing] = await connection.query(
    "SELECT id FROM users WHERE institution_id = ? OR email = ?",
    [institutionId, email],
  );
  if (existing.length > 0) {
    throw new Error("A user with this ID or email already exists; nothing changed");
  }

  // The admin never votes: the key column only needs a value, like seed.js
  const placeholderKey = crypto.randomBytes(32).toString("hex");
  const [result] = await connection.query(
    `INSERT INTO users
       (institution_id, username, password, role, email, public_key, registration_status)
     VALUES (?, ?, ?, 'admin', ?, ?, 'verified')`,
    [institutionId, name, await hashPassword(password), email, placeholderKey],
  );

  return { id: result.insertId, institutionId, email, password, generated };
}

async function main() {
  const options = readOptions(process.env, process.argv.slice(2));
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "localhost",
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database: process.env.DB_NAME || "voting_db",
  });
  try {
    const admin = await createAdmin(connection, options);
    console.log(`Created admin ${admin.institutionId} (${admin.email}), user #${admin.id}`);
    if (admin.generated) {
      console.log(`Password: ${admin.password}`);
      console.log("This password is shown only once. Change it after the first login (admin panel: Change password).");
    }
  } finally {
    await connection.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("create-admin failed:", err.message);
    process.exit(1);
  });
}

module.exports = { createAdmin, passwordProblem, readOptions };
