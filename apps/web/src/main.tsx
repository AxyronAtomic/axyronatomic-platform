import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

// Browser translation tools can rewrite text nodes behind React's back.
// That breaks React reconciliation and can throw DOM insertBefore errors.
// Keep the isolated admin host untranslated before React mounts.
if (window.location.hostname === "admin.axyronatomic.com") {
  document.documentElement.setAttribute("translate", "no");
  document.documentElement.classList.add("notranslate");
  document.body.setAttribute("translate", "no");
  document.body.classList.add("notranslate");
  const root = document.getElementById("root");
  root?.setAttribute("translate", "no");
  root?.classList.add("notranslate");
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
