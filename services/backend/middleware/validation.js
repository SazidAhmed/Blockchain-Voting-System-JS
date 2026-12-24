/**
 * Input Validation Middleware
 * Uses express-validator to sanitize and validate user inputs
 */

const { body, param, validationResult } = require("express-validator");

/**
 * Middleware to check validation results and return errors
 */
const validate = (req, res, next) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({
      message: "Validation failed",
      errors: errors.array().map((err) => ({
        field: err.path,
        message: err.msg,
      })),
    });
  }
  next();
};

// Same password rules for registration, password change and password reset
const newPasswordRules = (field) =>
  body(field)
    .isString()
    .withMessage("Password is required")
    .isLength({ min: 8 })
    .withMessage("Password must be at least 8 characters")
    .isLength({ max: 255 })
    .withMessage("Password too long")
    .matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/)
    .withMessage("Password must contain uppercase, lowercase, and number");

/**
 * Validation rules for user registration
 * Note: username, email, and role are sourced from the institutional directory
 * and are not validated from the request body.
 */
const validateRegistration = [
  body("institutionId")
    .trim()
    .notEmpty()
    .withMessage("Institution ID is required")
    .isLength({ min: 3, max: 50 })
    .withMessage("Institution ID must be 3-50 characters")
    .matches(/^[A-Z0-9_-]+$/i)
    .withMessage(
      "Institution ID can only contain letters, numbers, hyphens, and underscores",
    ),

  newPasswordRules("password"),

  body("publicKey")
    .optional()
    .trim()
    .isBase64()
    .withMessage("Public key must be base64 encoded")
    .isLength({ min: 64, max: 1024 })
    .withMessage("Invalid public key length"),

  validate,
];

/**
 * Validation rules for user login
 */
const validateLogin = [
  body("institutionId")
    .optional()
    .trim()
    .notEmpty()
    .withMessage("Institution ID is required")
    .isLength({ min: 3, max: 50 })
    .withMessage("Invalid institution ID length"),

  body("password")
    .notEmpty()
    .withMessage("Password is required")
    .isLength({ min: 1, max: 255 })
    .withMessage("Password too long"),

  body("loginType")
    .optional()
    .isIn(["voter", "admin"])
    .withMessage("Invalid login type"),

  validate,
];

const validateChangePassword = [
  body("currentPassword")
    .isString()
    .notEmpty()
    .withMessage("Current password is required")
    .isLength({ max: 255 })
    .withMessage("Password too long"),
  newPasswordRules("newPassword"),
  validate,
];

const validatePasswordReset = [
  body("institutionId")
    .isString()
    .withMessage("Institution ID is required"),
  body("code")
    .isString()
    .matches(/^\d{8}$/)
    .withMessage("The reset code has 8 digits"),
  newPasswordRules("newPassword"),
  validate,
];

/**
 * Validation rules for vote submission
 */
const validateVote = [
  param("id").isInt({ min: 1 }).withMessage("Invalid election ID"),
  // DO NOT convert to int - keep as string for signature verification

  body("encryptedBallot")
    .isString()
    .withMessage("Encrypted ballot is required")
    .trim()
    .isLength({ min: 10, max: 10000 })
    .withMessage("Invalid encrypted ballot length"),

  body("nullifier")
    .isString()
    .withMessage("Nullifier is required")
    .trim()
    .isHexadecimal()
    .withMessage("Nullifier must be hexadecimal")
    .isLength({ min: 64, max: 64 })
    .withMessage("Nullifier must be 64 characters (SHA-256)"),

  body("signature")
    .isString()
    .withMessage("Signature is required")
    .trim()
    .isBase64()
    .withMessage("Signature must be base64 encoded")
    .isLength({ min: 64, max: 512 })
    .withMessage("Invalid signature length"),

  body("publicKey")
    .isString()
    .withMessage("Public key is required")
    .trim()
    .isBase64()
    .withMessage("Public key must be base64 encoded")
    .isLength({ min: 64, max: 1024 })
    .withMessage("Invalid public key length"),

  body("electionId")
    .optional()
    // Keep as string to match frontend signature - DO NOT convert to int
    .isString()
    .withMessage("Election ID must be a string"),

  body("timestamp")
    .isInt({ min: 1000000000000 })
    .withMessage("Invalid timestamp"),
  // Keep timestamp as-is for signature verification

  validate,
];

/**
 * Validation rules for election ID parameter
 */
const validateElectionId = [
  param("id").isInt({ min: 1 }).withMessage("Invalid election ID").toInt(),

  validate,
];

/**
 * Validation rules for creating an election
 */
const validateCreateElection = [
  body("title")
    .trim()
    .notEmpty()
    .withMessage("Title is required")
    .isLength({ min: 5, max: 255 })
    .withMessage("Title must be 5-255 characters"),

  body("description")
    .trim()
    .notEmpty()
    .withMessage("Description is required")
    .isLength({ min: 10, max: 5000 })
    .withMessage("Description must be 10-5000 characters"),

  body("startDate")
    .notEmpty()
    .withMessage("Start date is required")
    .isISO8601()
    .withMessage("Invalid start date format")
    .toDate(),

  body("endDate")
    .notEmpty()
    .withMessage("End date is required")
    .isISO8601()
    .withMessage("Invalid end date format")
    .toDate()
    .custom((value, { req }) => {
      if (new Date(value) <= new Date(req.body.startDate)) {
        throw new Error("End date must be after start date");
      }
      return true;
    }),

  body("candidates")
    .isArray({ min: 2 })
    .withMessage("At least 2 candidates required")
    .custom((candidates) => {
      if (candidates.length > 50) {
        throw new Error("Maximum 50 candidates allowed");
      }
      return true;
    }),

  body("candidates.*.name")
    .trim()
    .notEmpty()
    .withMessage("Candidate name is required")
    .isLength({ min: 2, max: 255 })
    .withMessage("Candidate name must be 2-255 characters"),

  body("candidates.*.description")
    .optional()
    .trim()
    .isLength({ max: 1000 })
    .withMessage("Candidate description too long"),

  validate,
];

/**
 * One candidate added to an existing election (same rules as create). No
 * validate step: the route logs the refusal and answers with the first message.
 */
const candidateRules = [
  body("name")
    .isString()
    .withMessage("Candidate name is required")
    .bail()
    .trim()
    .notEmpty()
    .withMessage("Candidate name is required")
    .isLength({ min: 2, max: 255 })
    .withMessage("Candidate name must be 2-255 characters"),

  body("description")
    .optional({ values: "null" })
    .isString()
    .withMessage("Candidate description must be text")
    .bail()
    .trim()
    .isLength({ max: 1000 })
    .withMessage("Candidate description too long"),
];

/**
 * Validation rules for updating an election (same rules as create;
 * candidates optional). Text is stored as typed: the Vue apps escape on output.
 */
const validateUpdateElection = [
  param("id").isInt({ min: 1 }).withMessage("Invalid election ID"),

  body("title")
    .trim()
    .notEmpty()
    .withMessage("Title is required")
    .isLength({ min: 5, max: 255 })
    .withMessage("Title must be 5-255 characters"),

  body("description")
    .optional()
    .trim()
    .isLength({ max: 5000 })
    .withMessage("Description must be at most 5000 characters"),

  body("startDate")
    .notEmpty()
    .withMessage("Start date is required")
    .isISO8601()
    .withMessage("Invalid start date format"),

  body("endDate")
    .notEmpty()
    .withMessage("End date is required")
    .isISO8601()
    .withMessage("Invalid end date format")
    .custom((value, { req }) => {
      if (new Date(value) <= new Date(req.body.startDate)) {
        throw new Error("End date must be after start date");
      }
      return true;
    }),

  body("candidates")
    .optional()
    .isArray({ min: 2, max: 50 })
    .withMessage("Between 2 and 50 candidates required"),

  body("candidates.*.id")
    .optional({ values: "null" })
    .isInt({ min: 1 })
    .withMessage("Invalid candidate ID")
    .toInt(),

  body("candidates.*.name")
    .trim()
    .notEmpty()
    .withMessage("Candidate name is required")
    .isLength({ min: 2, max: 255 })
    .withMessage("Candidate name must be 2-255 characters"),

  body("candidates.*.description")
    .optional({ values: "null" })
    .trim()
    .isLength({ max: 1000 })
    .withMessage("Candidate description too long"),

  validate,
];

module.exports = {
  validate,
  validateUpdateElection,
  validateRegistration,
  validateLogin,
  validateChangePassword,
  validatePasswordReset,
  validateVote,
  validateElectionId,
  validateCreateElection,
  candidateRules,
};
