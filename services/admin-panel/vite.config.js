import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";

const plugins = [vue()];

// Devtools is off by default. Enable with: VITE_DEVTOOLS=true npm run dev
if (process.env.VITE_DEVTOOLS === "true") {
  const { default: vueDevTools } = await import("vite-plugin-vue-devtools");
  plugins.push(vueDevTools());
}

export default defineConfig({
  // "/admin/" in the production image (served under that path by nginx)
  base: process.env.VITE_BASE_PATH || "/",
  plugins,
  server: {
    host: "0.0.0.0",
    port: 5174,
    strictPort: false,
  },
});
