#!/usr/bin/env node
// Fails when a tracked *.test.ts is not reachable by its workspace's `npm test`
// command. The old `src/**/*.test.ts` scripts were expanded by the shell in
// some environments, silently dropping nested tests.
import { execFileSync } from "node:child_process";
import { readFileSync, globSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const tracked = execFileSync("git", ["ls-files", "-z", "*.test.ts"], { cwd: root, encoding: "utf8" })
  .split("\0").filter(Boolean).map((p) => resolve(root, p));

const workspaceDirs = [];
const rootPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
for (const pattern of rootPkg.workspaces ?? []) {
  for (const dir of globSync(`${pattern}/package.json`, { cwd: root })) {
    workspaceDirs.push(dirname(resolve(root, dir)));
  }
}

function globTokens(script) {
  const tokens = script.replace(/(^|\s)"([^"]+)"|(^|\s)'([^']+)'/g, (m, a, q1, b, q2) => ` ${q1 ?? q2 ?? ""}`)
    .split(/\s+/).filter(Boolean);
  const idx = tokens.indexOf("--test");
  if (idx === -1) return null;
  const rest = tokens.slice(idx + 1).filter((t) => !t.startsWith("-"));
  return rest;
}

const missing = [];
for (const dir of workspaceDirs) {
  let pkg;
  try { pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")); } catch { continue; }
  const script = pkg.scripts?.test;
  if (!script) continue;
  const files = tracked.filter((f) => f.startsWith(dir + "/"));
  if (files.length === 0) continue;
  const tokens = globTokens(script);
  if (tokens === null) continue; // not a node --test workspace
  // `$(find ...)` or a bare `node --test` (no positional paths) discovers recursively.
  const hasPaths = tokens.some((t) => /\*|\.test\.ts$|^src\/|^tests\//.test(t));
  const recursive = !hasPaths || script.includes("find ") || script.includes("$(");
  let discovered = [];
  if (!recursive) {
    for (const token of tokens) {
      for (const hit of globSync(token, { cwd: dir })) discovered.push(resolve(dir, hit));
    }
  }
  for (const f of files) {
    if (recursive || discovered.includes(f)) continue;
    missing.push(relative(root, f));
  }
}

if (missing.length) {
  console.error("Tests not discovered by any workspace test script:");
  for (const f of missing) console.error(`  ${f}`);
  process.exit(1);
}
console.log(`Test discovery OK: ${tracked.length} tracked test files covered.`);
