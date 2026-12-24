const mysql = require("mysql2/promise");
const dbConnection = require("./dbConnection");

// Create a connection pool
const pool = mysql.createPool({
  ...dbConnection,
  waitForConnections: true,
  connectionLimit: 25,
  queueLimit: 1000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
  connectTimeout: 10000,
  charset: "utf8mb4",
  idleTimeout: 60000,
});

module.exports = { pool };
