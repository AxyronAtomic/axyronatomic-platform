import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

test("the public entry point boots the React application without ad networks", () => {
  const html = read("index.html");
  assert.match(html, /<div id="root"><\/div>/);
  assert.match(html, /src="\/src\/main\.tsx"/);
  assert.match(html, /<html lang="es">/);
  assert.doesNotMatch(html, /adskeeper|mgid|_mgq/i);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline script tags (CSP script-src 'self')");
});

test("the React shell routes every public surface", () => {
  const app = read("src/App.tsx");
  for (const route of ['path="/"', 'path="/pricing"', 'path="/docs"', 'path="/support"', 'path="chat"', 'path="compute"', 'path="/auth/login"', 'path="/auth/register"']) {
    assert.ok(app.includes(route), `missing route ${route}`);
  }
  assert.ok(app.includes("<PublicLayout />"), "public surfaces share one layout");
});

test("production build keeps only the app, the admin console and legal pages", async () => {
  const { loadConfigFromFile } = await import("vite");
  const loaded = await loadConfigFromFile({ command: "build", mode: "production" }, path.join(root, "vite.config.ts"));
  assert.ok(loaded);
  const input = loaded.config.build?.rollupOptions?.input as Record<string, string>;
  assert.deepEqual(Object.keys(input).sort(), ["admin", "main", "privacy", "terms"]);
});

test("the production security headers no longer allow ad or tracker origins", () => {
  const config = read("vite.config.ts");
  assert.doesNotMatch(config, /adskeeper|mgid/i);
  assert.match(config, /script-src 'self';/);
  assert.match(config, /connect-src 'self' https:\/\/api\.axyronatomic\.com/);
});
