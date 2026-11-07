// Single source of truth for institution ID format.
// IDs are interpolated into institution-api URLs, so anything outside this
// alphabet (slashes, dots, percent-encoding) must never reach the HTTP client.

const INSTITUTION_ID_PATTERN = /^[A-Z0-9_-]{3,50}$/;

// Returns the normalised (upper-case, trimmed) ID, or null if invalid.
function normalizeInstitutionId(raw) {
  if (typeof raw !== "string") return null;
  const id = raw.trim().toUpperCase();
  return INSTITUTION_ID_PATTERN.test(id) ? id : null;
}

function maskEmail(email) {
  if (typeof email !== "string" || !email.includes("@")) return "";
  const [local, domain] = email.split("@");
  if (local.length <= 2) return `${local[0] || ""}***@${domain}`;
  return `${local[0]}${"*".repeat(Math.min(local.length - 2, 4))}${local.slice(-1)}@${domain}`;
}

module.exports = { INSTITUTION_ID_PATTERN, normalizeInstitutionId, maskEmail };
