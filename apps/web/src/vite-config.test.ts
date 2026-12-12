import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfigFromFile } from "vite";

const configPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../vite.config.ts");

test("vite preview allows only the production hosts and Railway preview subdomains", async () => {
  const loaded = await loadConfigFromFile({ command: "serve", mode: "production" }, configPath);
  assert.ok(loaded, "vite.config.ts must load");
  const allowed = loaded.config.preview?.allowedHosts;
  assert.ok(Array.isArray(allowed), "preview.allowedHosts must be an explicit list (not true)");
  assert.deepEqual(allowed, ["axyronatomic.com", "admin.axyronatomic.com", ".up.railway.app"]);
  assert.ok(!allowed.some((h) => h.includes("*")), "no wildcard hosts");
  assert.equal(loaded.config.preview?.port, 4173);
});
