import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
  // Keep the React application and the legacy multi-page frontend in one build.
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, "index.html"),
        platformReact: resolve(root, "platform-react.html"),
        login: resolve(root, "login.html"),
        register: resolve(root, "registro.html"),
        dashboard: resolve(root, "dashboard.html"),
        admin: resolve(root, "admin.html"),
        oauthCallback: resolve(root, "oauth/callback/index.html"),
      },
    },
  },
  // Production serves the built app with `vite preview`.
  preview: {
    host: "0.0.0.0",
    port: 4173,
    strictPort: true,
    allowedHosts: ["axyronatomic.com", "admin.axyronatomic.com"],
  },
});
