import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Verificación estructural de App.tsx: rutas, títulos, imports y anclaje del skip link.
// No se importa el componente para no arrastrar React/DOM al runtime de node:test.
const app = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");

test("App imports the Compute pages", () => {
  assert.match(app, /import \{ ComputePage \} from "\.\/pages\/ComputePage"/);
  assert.match(app, /import \{ ComputeJobPage \} from "\.\/pages\/ComputeJobPage"/);
});

test("App registers compute routes inside /app after support", () => {
  const appRoutes = app.slice(app.indexOf('<Route path="/app"'), app.indexOf('<Route path="/auth/login"'));
  assert.match(appRoutes, /<Route path="support" element=\{<Support \/>\} \/>/);
  assert.match(appRoutes, /<Route path="compute" element=\{<ComputePage \/>\} \/>/);
  assert.match(appRoutes, /<Route path="compute\/jobs\/:id" element=\{<ComputeJobPage \/>\} \/>/);
  assert.ok(
    appRoutes.indexOf('path="compute"') > appRoutes.indexOf('path="support"'),
    "compute route must come after support",
  );
  assert.match(appRoutes, /<Route index element=\{<Navigate to="\/app\/chat" replace \/>\} \/>/);
});

test("App declares the compute title and a job-detail prefix fallback", () => {
  assert.match(app, /"\/app\/compute": "Compute — AXYRON ATOMIC"/);
  assert.match(app, /pathname\.startsWith\("\/app\/compute\/jobs\/"\)/);
  assert.match(app, /"Ejecución Compute — AXYRON ATOMIC"/);
});

test("Client shell exposes a Compute NavLink in the workspace group", () => {
  assert.match(app, /<NavLink to="\/app\/compute" onClick=\{\(\) => setMenuOpen\(false\)\}>/);
  // Chat must keep its own link untouched.
  assert.match(app, /<NavLink to="\/app\/chat" onClick=\{\(\) => setMenuOpen\(false\)\}>/);
});

test("Client main region is the skip-link target", () => {
  assert.match(app, /<main id="main" tabIndex=\{-1\} className="client-content">/);
  assert.match(app, /<a className="skip" href="#main">Saltar al contenido<\/a>/);
});

test("Admin and public shells keep their own main anchors", () => {
  assert.match(app, /<main id="main" tabIndex=\{-1\}>\s*<Routes>/);
});
