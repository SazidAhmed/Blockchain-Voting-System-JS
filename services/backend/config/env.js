// Startup environment validation (M-55, M-02).
// Refuses to start with missing, short, or placeholder secrets in every NODE_ENV,
// because the shipped .env.example values are public.

const PLACEHOLDER_PATTERN = /change[-_]?me|your-super-secret/i;

function isPlaceholder(value) {
  return PLACEHOLDER_PATTERN.test(value || "");
}

// Returns a list of human-readable problems; empty list means OK.
function collectEnvProblems(env = process.env) {
  const problems = [];

  const requireSecret = (name, minLength) => {
    const value = env[name] || "";
    if (!value) {
      problems.push(`${name} is required`);
    } else if (isPlaceholder(value)) {
      problems.push(`${name} still has a placeholder value`);
    } else if (value.length < minLength) {
      problems.push(`${name} must be at least ${minLength} characters`);
    }
  };

  requireSecret("JWT_SECRET", 32);
  requireSecret("NULLIFIER_SECRET", 32);
  requireSecret("BLOCKCHAIN_API_KEY", 16);
  requireSecret("INSTITUTION_API_KEY", 16);

  if (env.JWT_SECRET && env.JWT_SECRET === env.NULLIFIER_SECRET) {
    problems.push("JWT_SECRET and NULLIFIER_SECRET must be different");
  }

  return problems;
}

function validateEnv(env = process.env) {
  const problems = collectEnvProblems(env);
  if (problems.length > 0) {
    console.error("FATAL: insecure or missing configuration:");
    for (const p of problems) console.error(`  - ${p}`);
    console.error(
      "Run `bash infra/scripts/generate-secrets.sh .env` to generate secrets.",
    );
    process.exit(1);
  }
}

module.exports = { validateEnv, collectEnvProblems, isPlaceholder };
