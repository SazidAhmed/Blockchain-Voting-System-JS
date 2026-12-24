let pool;

function getPool() {
  if (!pool) {
    const mysql = require("mysql2/promise");
    const isProd = process.env.NODE_ENV === "production";
    if (isProd && !process.env.DB_USER)
      throw new Error("DB_USER must be set in production");
    if (isProd && !process.env.DB_PASSWORD)
      throw new Error("DB_PASSWORD must be set in production");
    pool = mysql.createPool({
      host: process.env.DB_HOST || "localhost",
      port: parseInt(process.env.DB_PORT || "3306"),
      user: process.env.DB_USER,
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME,
      // MySQL 8.4 logins need the server's key, which mysql2 fetches without TLS
      // only when told to. Safe on a private network such as the Docker one.
      allowPublicKeyRetrieval: true,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 50,
      enableKeepAlive: true,
      keepAliveInitialDelay: 10000,
      connectTimeout: 10000,
      charset: "utf8mb4",
      idleTimeout: 60000,
    });
  }
  return pool;
}

// The database, its table and the grants are created by MySQL itself on a
// fresh data volume (services/backend/migrations/000_institution_db.sh), so
// this service never holds the MySQL root password. It seeds a sample
// directory only outside production; production must add real members.
async function initDatabase(db = getPool()) {
  const [[row]] = await db.query(
    "SELECT COUNT(*) AS cnt FROM institution_members",
  );
  if (row.cnt > 0) {
    console.log("Already seeded: " + row.cnt + " members");
    return;
  }
  if (process.env.NODE_ENV === "production") {
    console.log(
      "Institution directory is empty. Production does not seed sample members: add real members with POST /api/members.",
    );
    return;
  }
  const { seedMembers } = require("./seed");
  await seedMembers(db);
}

module.exports = { getPool, initDatabase };
