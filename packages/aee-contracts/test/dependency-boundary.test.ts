import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("@axyron/aee-contracts is a dependency-neutral workspace package", async () => {
  const manifest = JSON.parse(
    await readFile(resolve(packageRoot, "package.json"), "utf8"),
  ) as {
    name?: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };

  assert.equal(manifest.name, "@axyron/aee-contracts");
  assert.deepEqual(manifest.dependencies ?? {}, {});
  assert.deepEqual(manifest.optionalDependencies ?? {}, {});
  assert.deepEqual(manifest.peerDependencies ?? {}, {});
});

test("contracts source does not import persistence drivers or domain packages", async () => {
  const sourceFiles = [
    "src/errors.ts",
    "src/repositories.ts",
    "src/unit-of-work.ts",
    "src/index.ts",
  ];

  const forbidden = [
    /from\s+["'](?:@axyron\/(?:aee|db)|drizzle-orm|better-sqlite3|pg)(?:\/[^"']*)?["']/,
    /import\s*\(["'](?:@axyron\/(?:aee|db)|drizzle-orm|better-sqlite3|pg)(?:\/[^"']*)?["']\)/,
  ];

  for (const relativePath of sourceFiles) {
    const source = await readFile(resolve(packageRoot, relativePath), "utf8");
    for (const pattern of forbidden) {
      assert.doesNotMatch(source, pattern, `${relativePath} violates the dependency boundary`);
    }
  }
});

test("@axyron/db depends on contracts without depending back on the AEE domain", async () => {
  const dbManifest = JSON.parse(
    await readFile(resolve(packageRoot, "../db/package.json"), "utf8"),
  ) as { dependencies?: Record<string, string> };

  assert.equal(dbManifest.dependencies?.["@axyron/aee-contracts"], "0.1.0");
  assert.equal(dbManifest.dependencies?.["@axyron/aee"], undefined);
});
