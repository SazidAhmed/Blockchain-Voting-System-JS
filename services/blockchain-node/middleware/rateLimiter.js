const { rateLimit } = require("express-rate-limit");

// POST /vote only accepts the backend (API key), so every vote arrives from
// one IP. A low per-IP limit capped the whole election (it was 10 votes per
// minute). Keep a generous ceiling as a safety valve; tune NODE_VOTE_RATE_LIMIT.
const max = parseInt(process.env.NODE_VOTE_RATE_LIMIT, 10);

const voteLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: Number.isSafeInteger(max) && max > 0 ? max : 1200,
  message: { error: "Too many vote requests" },
  standardHeaders: true,
  legacyHeaders: false,
});

module.exports = { voteLimiter };
