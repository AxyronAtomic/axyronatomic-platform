import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

const cleanPages: Record<string, string> = {
  "/": "/index.html",
  "/login": "/login.html",
  "/registro": "/registro.html",
  "/dashboard": "/dashboard.html",
  "/admin": "/admin.html",
  "/platform-react": "/platform-react.html",
  "/oauth/callback": "/oauth/callback/index.html",
};

const legacyPages: Record<string, string> = {
  "/index.html": "/",
  "/login.html": "/login",
  "/registro.html": "/registro",
  "/dashboard.html": "/dashboard",
  "/admin.html": "/admin",
  "/platform-react.html": "/platform-react",
  "/oauth/callback/index.html": "/oauth/callback",
};

function cleanUrlMiddleware(req: Connect.IncomingMessage, res: Connect.ServerResponse, next: Connect.NextFunction) {
  if (!req.url) return next();

  const url = new URL(req.url, "http://localhost");
  const canonicalPath = legacyPages[url.pathname];
  if (canonicalPath) {
    res.statusCode = 301;
    res.setHeader("Location", canonicalPath + url.search);
    res.end();
    return;
  }

  const page = cleanPages[url.pathname];
  if (page) {
    req.url = page + url.search;
  } else if (url.pathname === "/oauth/callback/") {
    res.statusCode = 301;
    res.setHeader("Location", "/oauth/callback" + url.search);
    res.end();
    return;
  }

  next();
}

function cleanUrlPlugin() {
  return {
    name: "axyron-clean-page-urls",
    configureServer(server: { middlewares: Connect.Server }) {
      server.middlewares.use(cleanUrlMiddleware);
    },
    configurePreviewServer(server: { middlewares: Connect.Server }) {
      // Vite preview installs its static handler before this hook; prepend the
      // rewrite so extensionless page URLs are resolved before static fallback.
      const stack = (server.middlewares as Connect.Server & {
        stack: Array<{ route: string; handle: Connect.HandleFunction }>;
      }).stack;
      stack.unshift({ route: "", handle: cleanUrlMiddleware });
    },
  };
}

export default defineConfig({
  plugins: [react(), cleanUrlPlugin()],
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
        pricing: resolve(root, "pricing.html"),
        documentation: resolve(root, "documentacion.html"),
        terms: resolve(root, "terminos.html"),
        privacy: resolve(root, "privacidad.html"),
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
