import { defineConfig } from "vite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  server: { port: 5173, proxy: { "/api": { target: "http://localhost:8787", changeOrigin: true } } },
  preview: {
    allowedHosts: ["axyronatomic.com", "admin.axyronatomic.com"]
  },
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, "index.html"),
        login: resolve(root, "login.html"),
        register: resolve(root, "registro.html"),
        dashboard: resolve(root, "dashboard.html"),
        admin: resolve(root, "admin.html"),
        oauthCallback: resolve(root, "oauth/callback/index.html")
      }
    }
  }
});
