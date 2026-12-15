// req.ip honours the trust-proxy setting; raw X-Forwarded-For is client-controlled
function getClientIp(req) {
  return req.ip || req.socket?.remoteAddress || "unknown";
}

module.exports = { getClientIp };
