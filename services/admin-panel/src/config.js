export const API_BASE = import.meta.env.VITE_API_BASE_URL || "http://localhost:3000";

// Where the voter app is served. The public blockchain explorer lives there.
export const VOTER_APP_URL = (
  import.meta.env.VITE_FRONTEND_URL || "http://localhost:5173"
).replace(/\/+$/, "");
