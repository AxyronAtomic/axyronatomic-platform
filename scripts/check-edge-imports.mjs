#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";

const entry = path.resolve(process.argv[2] || "apps/api/src/worker.ts");
const root = path.resolve("apps/api/src");
const visited = new Set();
const forbidden = /^(?:node:|fs$|path$|crypto$|http$|https$|net$|tls$|stream$|buffer$|child_process$|worker_threads$|better-sqlite3$|pg$|bcryptjs$)/;
const errors = [];

function resolveImport(from, specifier) {
  if (!specifier.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), specifier);
  for (const candidate of [base, base.replace(/\.ts$/, "") + ".ts", base + ".ts", path.join(base, "index.ts")]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  errors.push(`Unresolved relative import: ${from} -> ${specifier}`);
  return null;
}

function visit(file) {
  if (visited.has(file)) return;
  visited.add(file);
  const source = fs.readFileSync(file, "utf8");
  if (/\b(?:process\.env|Buffer\b|__dirname\b|__filename\b)/.test(source)) {
    errors.push(`Node global found in Edge graph: ${path.relative(process.cwd(), file)}`);
  }
  const imports = [...source.matchAll(/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']|import\(["']([^"']+)["']\)/g)];
  for (const match of imports) {
    const specifier = match[1] || match[2];
    if (forbidden.test(specifier)) {
      errors.push(`Forbidden Edge import: ${path.relative(process.cwd(), file)} -> ${specifier}`);
      continue;
    }
    const resolved = resolveImport(file, specifier);
    if (resolved && resolved.startsWith(root + path.sep)) visit(resolved);
  }
}
visit(entry);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`Edge import graph OK: ${visited.size} local modules checked from ${path.relative(process.cwd(), entry)}`);
