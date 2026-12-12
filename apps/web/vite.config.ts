import { defineConfig, type Connect } from "vite";
import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import type { ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL(".", import.meta.url));

const cleanPages: Record<string, string> = {
  // The React shell owns every public surface. Legacy documents stay on disk
  // for direct .html access (they 301 to the canonical route) but never win
  // over the SPA, which is what Vite's html fallback would otherwise do.
  "/login": "/index.html",
  "/register": "/index.html",
  "/registro": "/index.html",
  "/pricing": "/index.html",
  "/docs": "/index.html",
  "/support": "/index.html",
  "/oauth/callback": "/index.html",
  "/platform-react": "/index.html",
  // The isolated admin host keeps its dedicated static console.
  "/admin": "/admin.html",
};

const legacyPages: Record<string, string> = {
  "/index.html": "/",
  "/login.html": "/auth/login",
  "/registro.html": "/auth/register",
  "/dashboard.html": "/app/chat",
  "/pricing.html": "/pricing",
  "/documentacion.html": "/docs",
  "/platform-react.html": "/",
  "/oauth/callback/index.html": "/oauth/callback",
};

function cleanUrlMiddleware(req: Connect.IncomingMessage, res: ServerResponse, next: Connect.NextFunction) {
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
      // Vite installs its html fallback before plugin middleware, so prepend the
      // rewrite to keep canonical product routes on the React shell.
      const stack = (server.middlewares as Connect.Server & {
        stack: Array<{ route: string; handle: Connect.HandleFunction }>;
      }).stack;
      stack.unshift({ route: "", handle: cleanUrlMiddleware });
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

function securityHeadersPlugin() {
  return {
    name: "axyron-security-headers",
    configurePreviewServer(server: { middlewares: Connect.Server }) {
      const stack = (server.middlewares as Connect.Server & {
        stack: Array<{ route: string; handle: Connect.HandleFunction }>;
      }).stack;
      const headers: Connect.HandleFunction = (req: Connect.IncomingMessage, res: ServerResponse, next: Connect.NextFunction) => {
        const requestPath = new URL(req.url || "/", "http://localhost").pathname;
        const requestHost = String(req.headers.host || "").split(":")[0].toLowerCase();
        let decodedPath = requestPath;
        try { decodedPath = decodeURIComponent(requestPath); } catch { /* keep the raw path for denylist matching */ }
        const probeSegments = decodedPath.toLowerCase().split("/").filter(Boolean);
        const sensitiveProbe = probeSegments.some((segment) =>
          segment === ".env" || segment.startsWith(".env.") || segment === ".git" ||
          segment === ".aws" || segment === "credentials.json" || segment === "secret.json" ||
          segment === "secrets.json" || segment === "id_rsa" || segment === "id_ed25519"
        );
        if (sensitiveProbe) {
          res.statusCode = 404;
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("X-Content-Type-Options", "nosniff");
          res.end("Not Found");
          return;
        }
        const adminAssets = new Set(["/admin", "/admin.html", "/admin.js", "/admin.css", "/admin-data.js"]);
        const adminHosts = new Set([
          "admin.axyronatomic.com",
          ...String(process.env.ADMIN_HOSTS || "")
            .split(",")
            .map((host) => host.trim().toLowerCase())
            .filter(Boolean),
        ]);
        if (adminAssets.has(requestPath) && !adminHosts.has(requestHost)) {
          res.statusCode = 404;
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Vary", "Host");
          res.end("Not Found");
          return;
        }
        if (adminAssets.has(requestPath)) {
          res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
          res.setHeader("Cache-Control", "private, no-store");
          res.setHeader("Vary", "Host");
        }
        res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("X-Frame-Options", "DENY");
        res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
        res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
        res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
        res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: https:; connect-src 'self' https://api.axyronatomic.com; frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self' https://api.axyronatomic.com; upgrade-insecure-requests");
        next();
      };
      stack.unshift({ route: "", handle: headers });
    },
  };
}

export default defineConfig({
  plugins: [react(), cleanUrlPlugin(), securityHeadersPlugin()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
  // Single React application for the public site and the signed-in workspace.
  // The isolated admin console and the legal pages stay as separate documents.
  build: {
    rollupOptions: {
      input: {
        main: resolve(root, "index.html"),
        admin: resolve(root, "admin.html"),
        terms: resolve(root, "terminos.html"),
        privacy: resolve(root, "privacidad.html"),
      },
    },
  },
  // Production serves the built app with `vite preview`.
  preview: {
    host: "0.0.0.0",
    port: 4173,
    strictPort: true,
    allowedHosts: ["axyronatomic.com", "admin.axyronatomic.com", ".up.railway.app"],
    // Railway preview host: forward same-origin /api calls to the API service
    // over the project's private network, so the preview needs no public API
    // hostname and no cross-origin configuration.
    proxy: {
      "/api": {
        target: process.env.PREVIEW_API_PROXY || "http://axyronapi.railway.internal:8080",
        changeOrigin: true,
      },
    },
  },
});
