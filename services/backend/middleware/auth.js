const jwt = require("jsonwebtoken");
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

// Middleware to verify JWT token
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

module.exports = { auth, adminAuth, isAdminRole, sessionCookieName };
