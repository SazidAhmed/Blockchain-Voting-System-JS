import axios from "axios";
import { API_BASE } from "../config";

const api = axios.create({
  baseURL: `${API_BASE}/api`,
  withCredentials: true,
  headers: { "Content-Type": "application/json", "x-client-app": "admin" },
});

api.interceptors.request.use((config) => {
  const csrf = document.cookie
    .split("; ")
    .find((r) => r.startsWith("csrf-token="))
    ?.split("=")[1];
  if (csrf) config.headers["x-csrf-token"] = csrf;
  return config;
});

// The session cookie lasts one hour. Once the server rejects it, drop the
// saved login and go to the login page instead of showing an empty dashboard.
function endExpiredSession(url = "") {
  if (/\/users\/(login|logout)$/.test(url)) return;
  if (!localStorage.getItem("admin_user")) return;
  localStorage.removeItem("admin_user");
  const loginPath = `${import.meta.env.BASE_URL}login`;
  if (window.location.pathname !== loginPath) {
    window.location.assign(loginPath);
  }
}

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (!error.response) {
      error.displayMessage =
        "Cannot reach the server. Please check your connection and ensure the backend is running.";
    } else {
      const { status, data } = error.response;
      const rawMessage = data?.message || data?.error;

      switch (status) {
        case 400:
          error.displayMessage =
            rawMessage || "Invalid request. Please check your input.";
          break;
        case 401:
          error.displayMessage =
            rawMessage || "Authentication failed. Please log in again.";
          endExpiredSession(error.config?.url);
          break;
        case 403:
          error.displayMessage =
            rawMessage || "You do not have permission to perform this action.";
          break;
        case 404:
          error.displayMessage =
            rawMessage || "The requested resource was not found.";
          break;
        case 429:
          error.displayMessage =
            rawMessage || "Too many requests. Please try again later.";
          break;
        case 500:
          error.displayMessage =
            rawMessage || "Server error. Please try again later.";
          break;
        case 502:
        case 503:
          error.displayMessage =
            "Service temporarily unavailable. Please try again later.";
          break;
        default:
          error.displayMessage =
            rawMessage || `Request failed (${status}). Please try again.`;
      }

      if (process.env.NODE_ENV !== "production" && data) {
        error.devDetail = { status, data, url: error.config?.url };
      }
    }
    return Promise.reject(error);
  },
);

export default api;
