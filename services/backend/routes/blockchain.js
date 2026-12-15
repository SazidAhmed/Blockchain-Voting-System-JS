// Public, read-only view of the ledger for the blockchain explorers.
//
// Browsers used to call the nodes directly with BLOCKCHAIN_API_KEY baked into
// the JS bundle — the same key that authorises writes and peer connections.
// The backend now holds the key and serves a sanitised, cached copy.
const express = require("express");
const axios = require("axios");

const router = express.Router();

const node = axios.create({
  baseURL: process.env.BLOCKCHAIN_NODE_URL,
  timeout: 5000,
  headers: process.env.BLOCKCHAIN_API_KEY
    ? { "x-api-key": process.env.BLOCKCHAIN_API_KEY }
    : {},
});

const CACHE_TTL_MS = 3000;
const cache = new Map(); // path -> { at, data }

async function cachedGet(path) {
  const hit = cache.get(path);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  const { data } = await node.get(path);
  cache.set(path, { at: Date.now(), data });
  return data;
}

// Defence in depth: never republish voter identity, even from legacy blocks
function sanitizeTransaction(tx) {
  if (!tx || typeof tx !== "object" || tx.type !== "VOTE") return tx;
  // eslint-disable-next-line no-unused-vars
  const { voterId, publicKey, signature, ...safe } = tx;
  return safe;
}

function sanitizeChain(chain) {
  return (Array.isArray(chain) ? chain : []).map((block) => ({
    ...block,
    data: {
      ...(block.data || {}),
      transactions: ((block.data && block.data.transactions) || []).map(
        sanitizeTransaction,
      ),
    },
  }));
}

function proxy(path, transform = (d) => d) {
  return async (req, res) => {
    try {
      res.json(transform(await cachedGet(path)));
    } catch (err) {
      console.error(`Blockchain read ${path} failed:`, err.message);
      res.status(503).json({ message: "Blockchain node unavailable" });
    }
  };
}

// The explorers get the newest blocks only; sending the whole chain on every
// refresh grew without limit. Sizes are rounded to a few steps so the cache
// holds at most MAX_BLOCKS / BLOCK_STEP entries.
const BLOCK_STEP = 200;
const MAX_BLOCKS = 2000;

// @route   GET /api/blockchain/chain?last=N
// @desc    Newest N blocks (default 200, max 2000). `length` is the total
//          number of blocks, `totalVotes` the number of votes on the chain.
router.get("/chain", (req, res) => {
  const asked = parseInt(req.query.last, 10);
  const last =
    Number.isSafeInteger(asked) && asked > 0
      ? Math.min(Math.ceil(asked / BLOCK_STEP) * BLOCK_STEP, MAX_BLOCKS)
      : BLOCK_STEP;
  return proxy(`/chain?last=${last}`, (d) => ({
    chain: sanitizeChain(d.chain),
    length: d.length,
    from: d.from,
    totalVotes: d.totalVotes,
  }))(req, res);
});

// @route   GET /api/blockchain/node-status
router.get("/node-status", proxy("/node/status"));

// @route   GET /api/blockchain/network-status
router.get("/network-status", proxy("/network/status"));

module.exports = router;
module.exports.sanitizeChain = sanitizeChain;
