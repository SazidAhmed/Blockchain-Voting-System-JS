// MySQL connection settings shared by the pool, the scripts and the migrations
require("dotenv").config();

module.exports = {
  host: process.env.DB_HOST || "localhost",
  port: process.env.DB_PORT || 3306,
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "voting_db",
  // MySQL 8.4 accounts log in with caching_sha2_password. Without TLS, mysql2
  // refuses to fetch the server's key unless this is set, and nothing could
  // connect. Safe only on a private network such as the Docker one; use the
  // `ssl` option when MySQL runs elsewhere.
  allowPublicKeyRetrieval: true,
};
