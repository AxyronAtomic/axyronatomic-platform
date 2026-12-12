// Aplica el tema guardado antes de que el panel monte. Vive en un módulo
// aparte (importado primero) para que la CSP de producción pueda exigir
// script-src 'self' sin scripts inline en admin.html.
try {
  const mode = localStorage.getItem("axyron-theme") || "system";
  const dark = mode === "system" ? matchMedia("(prefers-color-scheme: dark)").matches : mode === "dark";
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.mode = mode;
} catch {
  document.documentElement.dataset.theme = "dark";
  document.documentElement.dataset.mode = "system";
}
