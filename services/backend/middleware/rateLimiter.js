const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

// Operators can raise limits for shared campus NATs, e.g. RATE_LIMIT_GENERAL_MAX=1000
const envInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

function createLimiter({ windowMs, max, message, keyGenerator }) {
  return rateLimit({
    windowMs,
    max,
    ...(keyGenerator ? { keyGenerator } : {}),
    message: { message },
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, res) => {
      res.status(429).json({
        message,
        retryAfter: Math.ceil(req.rateLimit.resetTime / 1000),
      });
    },
  });
}

const registerLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message:
    "Too many registration attempts from this IP, please try again after 15 minutes",
});
const loginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message:
    "Too many login attempts from this IP, please try again after 15 minutes",
});
// Per account (must run after auth): voters behind one campus NAT share an
// IP, so an IP-keyed vote limit would lock out everyone after 10 votes.
const voteLimiter = createLimiter({
  windowMs: 60 * 60 * 1000,
  max: envInt("RATE_LIMIT_VOTE_MAX", 10),
  message: "Too many voting attempts, please slow down",
  keyGenerator: (req) =>
    req.user ? `user:${req.user.id}` : ipKeyGenerator(req.ip),
});
const generalLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: envInt("RATE_LIMIT_GENERAL_MAX", 100),
  message: "Too many requests from this IP, please try again later",
});
const otpLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message:
    "Too many verification code requests. Please try again after 15 minutes.",
});

// Public directory lookup proxy: tight limit to slow directory enumeration
const lookupLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many directory lookups. Please try again after 15 minutes.",
});

module.exports = {
  lookupLimiter,
  registerLimiter,
  loginLimiter,
  voteLimiter,
  otpLimiter,
  generalLimiter,
};
