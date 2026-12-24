import "./assets/tokens.css";

import { createPinia } from "pinia";
import { createApp } from "vue";
import App from "./App.vue";
import router from "./router/index.js";
import { useAuthStore } from "./store/auth.js";

// Saved choice first, then the system setting. The theme buttons read this attribute.
const savedTheme = localStorage.getItem("theme");
const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
document.documentElement.setAttribute(
  "data-theme",
  savedTheme || (systemDark ? "dark" : "light"),
);

const app = createApp(App);

const pinia = createPinia();
app.use(pinia);

// Initialize auth from localStorage before mounting
const authStore = useAuthStore();
authStore.initializeAuth();

app.use(router);

app.mount("#app");
