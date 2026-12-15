const jwt = require("jsonwebtoken");
const { pool } = require("../config/db");
const tokenBlacklist = require("../utils/tokenBlacklist");
require("dotenv").config();

const COOKIE_BY_APP = { voter: "voter_token", admin: "admin_token" };

// The web apps send `x-client-app: voter|admin`. Any other value counts as
// absent (curl scripts). Admin and voter sessions share the browser origin, so
// an app must never pick up the other app's cookie.
function clientApp(req) {
  const app = req.header("x-client-app");
  return Object.hasOwn(COOKIE_BY_APP, app) ? app : null;
}

function isAdminRole(role) {
  return role === "admin" || role === "board_member";
}

// Cookie that holds the caller's session: the one for the calling app, else
// the one for the user's role
function sessionCookieName(req) {
  const app = clientApp(req);
  if (app) return COOKIE_BY_APP[app];
  return isAdminRole(req.user?.role) ? "admin_token" : "voter_token";
}

const SUSPENDED_MESSAGE =
  "This account is suspended. Please contact the administration.";

// Middleware to verify JWT token. Besides the token itself it checks the
// account row, so a suspended or deleted user, or a token issued before the
// last password change, is refused on every route that uses auth.
async function auth(req, res, next) {
  let token = req.header("x-auth-token");

  if (!token) {
    const authHeader = req.header("Authorization");
    if (authHeader && authHeader.startsWith("Bearer ")) {
      token = authHeader.substring(7);
    }
  }

  if (!token) {
    const app = clientApp(req);
    token = app
      ? req.cookies?.[COOKIE_BY_APP[app]]
      : req.cookies?.admin_token ||
        req.cookies?.voter_token ||
        req.cookies?.token;
  }

  if (!token) {
    return res.status(401).json({ message: "No token, authorization denied" });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET, {
      algorithms: ["HS256"],
    });

    if (decoded.jti && (await tokenBlacklist.has(decoded.jti))) {
      return res.status(401).json({ message: "Token revoked" });
    }

    let account;
    try {
      [[account]] = await pool.query(
        "SELECT registration_status, password_changed_at FROM users WHERE id = ?",
        [decoded.id],
      );
    } catch (dbErr) {
      console.error("Auth account check failed:", dbErr.message);
      return res.status(500).json({ message: "Server error" });
    }
    if (!account) {
      return res.status(401).json({
        message: "Invalid authentication token. Please log in again.",
        code: "TOKEN_INVALID",
      });
    }
    if (account.registration_status === "suspended") {
      return res
        .status(403)
        .json({ message: SUSPENDED_MESSAGE, code: "ACCOUNT_SUSPENDED" });
    }
    // iat counts whole seconds, password_changed_at milliseconds
    if (
      account.password_changed_at != null &&
      !(decoded.iat >= Math.floor(Number(account.password_changed_at) / 1000))
    ) {
      return res.status(401).json({
        message: "Your password was changed. Please log in again.",
        code: "PASSWORD_CHANGED",
      });
    }

    req.user = decoded;
    next();
  } catch (err) {
    if (err.name === "TokenExpiredError") {
      return res.status(401).json({
        message: "Session expired. Please log in again.",
        code: "TOKEN_EXPIRED",
      });
    } else if (err.name === "JsonWebTokenError") {
      return res.status(401).json({
        message: "Invalid authentication token. Please log in again.",
        code: "TOKEN_INVALID",
      });
    } else {
      return res.status(401).json({
        message: "Token verification failed. Please log in again.",
        code: "TOKEN_ERROR",
      });
    }
  }
}

// Middleware to check if user is an admin (must be used AFTER auth middleware)
function adminAuth(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ message: "No token, authorization denied" });
  }

  if (isAdminRole(req.user.role)) {
    next();
  } else {
    res
      .status(403)
      .json({ message: "Access denied. Admin privileges required." });
  }
}

module.exports = {
  auth,
  adminAuth,
  isAdminRole,
  sessionCookieName,
  SUSPENDED_MESSAGE,
};
