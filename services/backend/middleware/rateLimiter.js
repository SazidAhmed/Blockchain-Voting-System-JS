const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

// A whole campus shares one public address, so the per-address ceilings are
// sized for thousands of voters; the per-account limits below do the real
// throttling. Operators can tune them, e.g. RATE_LIMIT_GENERAL_MAX=5000
const envInt = (name, fallback) => {
  const n = parseInt(process.env[name], 10);
  return Number.isSafeInteger(n) && n > 0 ? n : fallback;
};

function createLimiter({ windowMs, max, message, keyGenerator, failedOnly }) {
  return rateLimit({
    windowMs,
    max,
    ...(failedOnly ? { skipSuccessfulRequests: true } : {}),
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

// Voters on campus share one public address. Limits keyed by address alone
// let the first few students lock everyone else out, so sign-in, registration
// and email-code attempts are counted per address + account. A higher
// per-address ceiling (authIpLimiter) still slows one address that tries many
// accounts.
const accountKey = (req) => {
  const id = String(req.body?.institutionId || req.user?.institutionId || "")
    .trim()
    .toUpperCase()
    .slice(0, 50);
  return `${ipKeyGenerator(req.ip)}|${id}`;
};
const authIpLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: envInt("RATE_LIMIT_AUTH_IP_MAX", 6000),
  message: "Too many sign-in requests from this network, please try again later",
});

const registerLimiter = [
  authIpLimiter,
  createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: accountKey,
    message:
      "Too many registration attempts, please try again after 15 minutes",
  }),
];
const loginLimiter = [
  authIpLimiter,
  createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 30,
    failedOnly: true,
    keyGenerator: accountKey,
    message: "Too many login attempts, please try again after 15 minutes",
  }),
];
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
  max: envInt("RATE_LIMIT_GENERAL_MAX", 100000),
  message: "Too many requests from this IP, please try again later",
});
const otpLimiter = [
  authIpLimiter,
  createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: accountKey,
    message:
      "Too many verification code requests. Please try again after 15 minutes.",
  }),
];

// Code routes for a logged-in user, counted per user (must run after auth).
// otpLimiter takes the ID from the body, so junk sent to the public routes
// would otherwise also block the real user's new-device code.
const userCodeLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many verification attempts. Please try again after 15 minutes.",
  keyGenerator: (req) => `user:${req.user.id}`,
});
const changePasswordLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  failedOnly: true,
  message: "Too many password change attempts. Please try again after 15 minutes.",
  keyGenerator: (req) => `user:${req.user.id}`,
});

// Public password reset. Besides the address ceiling, each ID has its own
// budget whatever the address: the code is short enough to guess, so tries from many
// addresses must not add up. The price is that a stranger can use up the
// budget of an ID and delay that one reset by 15 minutes; nothing else.
const idKey = (req) =>
  `reset:${String(req.body?.institutionId || "").trim().toUpperCase().slice(0, 50)}`;
const resetCodeLimiter = [
  authIpLimiter,
  createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 5,
    keyGenerator: idKey,
    message: "Too many password reset requests. Please try again after 15 minutes.",
  }),
];
const resetLimiter = [
  authIpLimiter,
  createLimiter({
    windowMs: 15 * 60 * 1000,
    max: 10,
    keyGenerator: idKey,
    message: "Too many password reset attempts. Please try again after 15 minutes.",
  }),
];

// Public directory lookup proxy: limited to slow directory enumeration. Every
// registering voter needs it, so it is as high as the other address ceiling.
const lookupLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  max: envInt("RATE_LIMIT_LOOKUP_MAX", 6000),
  message: "Too many directory lookups. Please try again after 15 minutes.",
});

module.exports = {
  lookupLimiter,
  registerLimiter,
  loginLimiter,
  voteLimiter,
  otpLimiter,
  userCodeLimiter,
  changePasswordLimiter,
  resetCodeLimiter,
  resetLimiter,
  generalLimiter,
};
