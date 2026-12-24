const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });

// Environment validation (M-55): run at startup, not at module scope.
// Rejects missing, short, and placeholder secrets in every NODE_ENV.
const { validateEnv } = require("./config/env");

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const {
  csrfProtection,
  setCsrfToken,
  rotateCsrfToken,
} = require("./middleware/csrf");
const { generalLimiter } = require("./middleware/rateLimiter");
const { pool } = require("./config/db");
const userRoutes = require("./routes/users");
const electionRoutes = require("./routes/elections");
const emailService = require("./services/emailService");

const app = express();
const PORT = process.env.PORT || 3000;

// Trust X-Forwarded-For only when a reverse proxy really is in front
// (TRUST_PROXY=1 behind nginx in docker-compose.prod.yml). Trusting it while
// the backend is reachable directly lets any client spoof its IP and bypass
// every per-IP rate limit (login, OTP, registration, votes).
function parseTrustProxy(value) {
  if (value === undefined || value === "" || value === "false") return false;
  if (/^\d+$/.test(value)) return Number(value);
  return value; // e.g. "loopback, 10.0.0.0/8"
}
app.set("trust proxy", parseTrustProxy(process.env.TRUST_PROXY));

// Health check endpoint (before CORS so Docker healthcheck without Origin header works)
app.get("/health", (req, res) => {
  res.status(200).json({ status: "ok", message: "Server is running" });
});

// Root discovery route — dev only (hides service details in production)
if (process.env.NODE_ENV !== "production") {
  app.get("/", (req, res) => {
    res.json({
      service: "Backend API",
      version: "1.0.0",
      port: PORT,
      endpoints: {
        health: "/health",
        users: "/api/users",
        elections: "/api/elections",
      },
    });
  });
}

// Security Middleware
app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "https:"],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        mediaSrc: ["'self'"],
        frameSrc: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false, // Allow frontend to embed resources
    hsts: {
      maxAge: 31536000, // 1 year
      includeSubDomains: true,
      preload: true,
    },
  }),
);

// CORS Configuration - Restrict to known origins
// Set CORS_ALLOWED_ORIGINS as a comma-separated list in production.
// Fallback: dev defaults cover both frontend (5173) and admin panel (5174).
const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
if (allowedOrigins.length === 0) {
  allowedOrigins.push(
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
  );
}

const corsOptions = {
  origin: function (origin, callback) {
    // Allow requests with no origin (non-browser clients: curl, Postman, server-to-server)
    if (!origin) return callback(null, true);

    if (allowedOrigins.indexOf(origin) !== -1) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true,
  optionsSuccessStatus: 200,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  allowedHeaders: [
    "Content-Type",
    "Authorization",
    "x-auth-token",
    "x-csrf-token",
    "x-client-app",
  ],
};
app.use(cors(corsOptions));

// Global rate limiting
app.use(generalLimiter);

// Body Parser with size limits
app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: false, limit: "1mb" }));
app.use(cookieParser());
app.use(setCsrfToken);
app.use(csrfProtection);
app.use(rotateCsrfToken);

// Request timeout middleware (30 seconds)
app.use((req, res, next) => {
  req.setTimeout(30000, () => {
    if (!res.headersSent) res.status(408).json({ message: "Request timeout" });
  });
  res.setTimeout(30000, () => {
    if (!res.headersSent) res.status(408).json({ message: "Response timeout" });
  });
  next();
});

// Disable X-Powered-By header
app.disable("x-powered-by");

// Routes
app.use("/api/users", userRoutes);
app.use("/api/elections", electionRoutes);
// Read-only, sanitised ledger view for the explorers (node key stays server-side)
app.use("/api/blockchain", require("./routes/blockchain"));
// Admin directory management (institution key stays server-side)
app.use("/api/admin/institution", require("./routes/adminInstitution"));

// 404 handler
app.use((req, res) => {
  res.status(404).json({
    error: "Not Found",
    message: `${req.method} ${req.originalUrl} does not exist`,
    status: 404,
  });
});

// Closes elections whose end date passed and releases their results — checks every 60s
const autoReleaseInterval = setInterval(async () => {
  try {
    // Compare with this process's clock (not MySQL NOW()): election dates are
    // written and checked from here, so one clock decides when voting ends.
    // Also completes elections that were released early but are still 'active'.
    const [result] = await pool.query(
      `UPDATE elections
       SET status = 'completed', results_released = TRUE,
           results_released_at = COALESCE(results_released_at, NOW())
       WHERE status = 'active' AND end_date < ?`,
      [new Date()],
    );
    if (result.affectedRows > 0) {
      console.log(
        `🔓 Completed ${result.affectedRows} ended election(s) and released their results`,
      );
    }
  } catch (err) {
    console.error("Election end scheduler error:", err.message);
  }
}, 60000);

// Stop accepting, let running requests (a vote mid-transaction) finish, then
// close the pool
let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log("\nShutting down...");
  clearInterval(autoReleaseInterval);
  console.log("Election end scheduler stopped");
  // docker kills the container 10 seconds after SIGTERM
  setTimeout(() => process.exit(1), 8000).unref();
  server.close(async () => {
    await pool.end().catch((err) => console.error("Error closing pool:", err));
    process.exit(0);
  });
  // A connection that was busy just now must not stay open once it is idle
  server.keepAliveTimeout = 1;
  server.closeIdleConnections();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

// Global error handler - sanitize error messages
app.use((err, req, res, next) => {
  // Log error for debugging (but don't expose to client)
  console.error("Error:", err);

  // Determine status code
  const statusCode = err.statusCode || err.status || 500;

  // Only expose stack traces when explicitly in development mode (L-38)
  const isDev = process.env.NODE_ENV === "development";

  res.status(statusCode).json({
    message: isDev
      ? err.message || "Internal server error"
      : statusCode >= 500
        ? "An error occurred processing your request"
        : err.message || "An error occurred",
    ...(isDev && {
      stack: err.stack,
      code: err.code,
      type: err.name,
    }),
  });
});

// Email service initializes lazily on first institutional email (Ethereal account created on demand)
validateEnv();
const server = app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  console.log("Security features enabled:");
  console.log("  ✓ Helmet.js (Security headers)");
  console.log("  ✓ CORS (Restricted origin)");
  console.log("  ✓ Input validation (express-validator)");
  console.log("  ✓ Rate limiting");
  console.log("  ✓ Request timeouts");
  console.log("  ✓ Body size limits");
  console.log("  ✓ Email OTP verification");
});

// M-38: handle port-in-use instead of crashing with an uncaught error
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`FATAL: Port ${PORT} already in use`);
    process.exit(1);
  }
  throw err;
});

module.exports = app; // Export for testing
