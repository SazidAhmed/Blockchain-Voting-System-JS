// Admin management of the institutional directory (who is eligible to vote).
//
// The admin panel used to call institution-api directly with
// INSTITUTION_API_KEY in its JS bundle, so anyone could read the key and
// edit the voter directory. These routes keep the key on the server and add
// admin authentication, input validation and admin audit logging.
const express = require("express");
const axios = require("axios");
const { auth, adminAuth } = require("../middleware/auth");
const { withAdminAudit } = require("../middleware/auditMiddleware");
const { normalizeInstitutionId } = require("../utils/institutionId");

const router = express.Router();
router.use(auth, adminAuth);

const directory = axios.create({
  baseURL: process.env.INSTITUTION_API_URL || "http://localhost:4000",
  timeout: 5000,
  maxRedirects: 0,
  headers: process.env.INSTITUTION_API_KEY
    ? { "x-api-key": process.env.INSTITUTION_API_KEY }
    : {},
  // Pass directory status codes through to the client
  validateStatus: () => true,
});

const ROLES = new Set(["student", "teacher", "staff"]);
const EMAIL_PATTERN = /^[^\s@]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;

// Column sizes of institution_members (services/backend/migrations/000_institution_db.sh).
// institution-api validates the same limits in src/routes/members.js.
const LIMITS = {
  institution_id: 20,
  full_name: 100,
  email: 120,
  department: 100,
  year_level: 20,
};

function cleanText(value, max) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  return v.length >= 1 && v.length <= max ? v : null;
}

// Returns { member } or { error }
function parseMember(body, { requireId }) {
  const member = {};
  if (requireId) {
    member.institution_id = normalizeInstitutionId(body.institution_id);
    if (!member.institution_id) return { error: "Invalid institution ID" };
    if (member.institution_id.length > LIMITS.institution_id)
      return { error: `Institution ID must be at most ${LIMITS.institution_id} characters` };
  }
  member.full_name = cleanText(body.full_name, LIMITS.full_name);
  member.email = cleanText(body.email, LIMITS.email);
  member.role = typeof body.role === "string" ? body.role : null;
  member.department = cleanText(body.department, LIMITS.department);
  if (!member.full_name) return { error: `Full name is required (max ${LIMITS.full_name} characters)` };
  if (!member.email) return { error: `Email is required (max ${LIMITS.email} characters)` };
  if (!EMAIL_PATTERN.test(member.email)) return { error: "A valid email is required" };
  if (!ROLES.has(member.role)) return { error: "Role must be student, teacher or staff" };
  if (!member.department) return { error: `Department is required (max ${LIMITS.department} characters)` };
  if (body.year_level !== undefined && body.year_level !== null && body.year_level !== "") {
    const year = cleanText(String(body.year_level), LIMITS.year_level);
    if (!year) return { error: `Year level must be at most ${LIMITS.year_level} characters` };
    member.year_level = year;
  }
  return { member };
}

async function forward(res, request) {
  try {
    const r = await request();
    res.status(r.status).json(r.data);
  } catch (err) {
    console.error("Institution directory request failed:", err.message);
    res.status(503).json({ message: "Institutional directory unavailable" });
  }
}

// @route   GET /api/admin/institution/members?page&limit&role&voter
router.get("/members", (req, res) => {
  const params = {};
  const page = parseInt(req.query.page, 10);
  const limit = parseInt(req.query.limit, 10);
  if (page > 0) params.page = page;
  if (limit > 0) params.limit = Math.min(limit, 100);
  if (ROLES.has(req.query.role)) params.role = req.query.role;
  if (req.query.voter === "true" || req.query.voter === "false") params.voter = req.query.voter;
  return forward(res, () => directory.get("/api/members", { params }));
});

// @route   GET /api/admin/institution/search?q
router.get("/search", (req, res) => {
  const q = cleanText(req.query.q, 100);
  if (!q || q.length < 2) {
    return res.status(400).json({ message: "Search term must be 2-100 characters" });
  }
  return forward(res, () => directory.get("/api/search", { params: { q } }));
});

// @route   POST /api/admin/institution/members
router.post(
  "/members",
  withAdminAudit("CREATE_INSTITUTION_MEMBER", "institution_members"),
  (req, res) => {
    const { member, error } = parseMember(req.body || {}, { requireId: true });
    if (error) return res.status(400).json({ message: error });
    return forward(res, () => directory.post("/api/members", member));
  },
);

// @route   PUT /api/admin/institution/members/:id
router.put(
  "/members/:id",
  withAdminAudit("UPDATE_INSTITUTION_MEMBER", "institution_members"),
  (req, res) => {
    const id = normalizeInstitutionId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid institution ID" });
    const { member, error } = parseMember(req.body || {}, { requireId: false });
    if (error) return res.status(400).json({ message: error });
    return forward(res, () =>
      directory.put(`/api/members/${encodeURIComponent(id)}`, member),
    );
  },
);

// @route   DELETE /api/admin/institution/members/:id
router.delete(
  "/members/:id",
  withAdminAudit("DELETE_INSTITUTION_MEMBER", "institution_members"),
  (req, res) => {
    const id = normalizeInstitutionId(req.params.id);
    if (!id) return res.status(400).json({ message: "Invalid institution ID" });
    return forward(res, () =>
      directory.delete(`/api/members/${encodeURIComponent(id)}`),
    );
  },
);

module.exports = router;
module.exports.parseMember = parseMember;
module.exports.LIMITS = LIMITS;
