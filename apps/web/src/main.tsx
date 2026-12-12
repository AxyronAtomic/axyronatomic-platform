import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { isAdminHost } from "./lib/hosts";
import "./styles.css";
import "./ui.css";

// Apply the saved theme before the first paint. Kept in the bundle (not inline)
// so the production CSP can enforce script-src 'self'.
try {
  const mode = localStorage.getItem("axyron-theme") || "dark";
  document.documentElement.dataset.theme = mode === "light" ? "light" : "dark";
  document.documentElement.dataset.mode = mode;
} catch {
  document.documentElement.dataset.theme = "dark";
  document.documentElement.dataset.mode = "dark";
}

// The admin console is an isolated static document on its own host.
const isAdminRoot = isAdminHost(window.location.hostname)
  && (window.location.pathname === "/" || window.location.pathname === "/index.html");

if (isAdminRoot) {
  window.location.replace("/admin" + window.location.search + window.location.hash);
} else {
  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
