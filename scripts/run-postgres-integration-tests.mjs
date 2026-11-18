#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import pg from "pg";

const repoRoot = path.resolve(import.meta.dirname, "..");
const adminUrl = process.env.POSTGRES_TEST_ADMIN_URL || "";

function usage() {
  console.error([
    "Usage:",
    "  POSTGRES_TEST_ADMIN_URL=postgresql://user:pass@127.0.0.1:54329/postgres \\",
    "    node scripts/run-postgres-integration-tests.mjs [--only=all|db|api|gpu] [--keep]",
    "",
    "The admin URL must target an isolated local/test PostgreSQL instance.",
    "Each test file runs against a freshly created temporary database that is",
    "dropped afterwards. Credentials are read only from the environment.",
  ].join("\n"));
}

function redact(raw) {
  try {
    const u = new URL(raw);
    u.password = "";
    return u.toString();
  } catch {
    return "<invalid-url>";
  }
}

function assertSafeAdminUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error("POSTGRES_TEST_ADMIN_URL is not a valid URL"); }
  if (u.protocol !== "postgres:" && u.protocol !== "postgresql:") {
    throw new Error("POSTGRES_TEST_ADMIN_URL must use postgres:// or postgresql://");
  }
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const db = u.pathname.replace(/^\//, "").toLowerCase();
  const safeHost = ["localhost", "127.0.0.1", "::1", "postgres"].includes(host)
    || /(^|[.-])(test|local|dev|ci|tmp)([.-]|$)/.test(host);
  const safeDb = ["postgres", "template1"].includes(db)
    || /(test|ci|local|dev|tmp|smoke)/.test(db);
  if (process.env.ALLOW_UNSAFE_DB_TEST_URL !== "true" && (!safeHost || !safeDb)) {
    throw new Error(`refusing_unverified_postgres_admin_url:${redact(raw)}`);
  }
  if (!db) throw new Error("POSTGRES_TEST_ADMIN_URL must include an administrative database name");
  return u;
}

function collect(relativeDir, recursive = false) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (recursive) walk(full);
      } else if (entry.name.endsWith(".test.ts")) {
        out.push(full);
      }
    }
  };
  walk(path.join(repoRoot, relativeDir));
  return out.sort();
}

function parseCounts(output) {
  const last = (label) => {
    let value = 0;
    for (const match of output.matchAll(new RegExp(`^# ${label} (\\d+)$`, "gm"))) value = Number(match[1]);
    return value;
  };
  return { tests: last("tests"), pass: last("pass"), fail: last("fail"), skipped: last("skipped") };
}

function run(command, args, env, onSpawn) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: repoRoot,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    onSpawn(child);
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    child.on("close", (code, signal) => resolve({ code, signal, output }));
  });
}

function databaseName(counter) {
  return `axyron_phase25_it_${Date.now()}_${counter}_${Math.random().toString(36).slice(2, 8)}`;
}

async function main() {
  if (!adminUrl) { usage(); process.exit(2); }
  const onlyArg = process.argv.find((arg) => arg.startsWith("--only="));
  const only = onlyArg ? onlyArg.slice("--only=".length) : "all";
  if (!["all", "db", "api", "gpu"].includes(only)) { usage(); process.exit(2); }
  const keep = process.argv.includes("--keep");

  assertSafeAdminUrl(adminUrl);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();

  const targets = [];
  if (only === "all" || only === "db") {
    for (const file of [...collect("packages/db/src"), ...collect("packages/db/src/aee/postgres")]) {
      targets.push({ workspace: "db", file, args: ["--test", "--import", "tsx", path.relative(repoRoot, file)] });
    }
  }
  if (only === "all" || only === "api") {
    for (const file of collect("apps/api/src", true)) {
      targets.push({ workspace: "api", file, args: ["--test", "--import", "tsx", "--import", "./apps/api/src/test-env.mjs", path.relative(repoRoot, file)] });
    }
  }
  if (only === "gpu") {
    for (const file of collect("packages/gpu-bridge/src")) {
      targets.push({ workspace: "gpu-bridge", file, args: ["--test", "--import", "tsx", path.relative(repoRoot, file)] });
    }
  }

  const created = [];
  const createdRoles = [];
  let aborted = false;
  let currentChild = null;
  const onSignal = () => {
    aborted = true;
    currentChild?.kill("SIGTERM");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const totals = { tests: 0, pass: 0, fail: 0, skipped: 0 };
  const failures = [];
  let counter = 0;
  try {
    for (const target of targets) {
      if (aborted) break;
      const name = databaseName(++counter);
      const role = `axyron_phase25_role_${Date.now()}_${counter}_${randomBytes(4).toString("hex")}`;
      const password = randomBytes(24).toString("base64url");
      await client.query(`CREATE ROLE "${role}" LOGIN PASSWORD '${password}'`);
      createdRoles.push(role);
      await client.query(`CREATE DATABASE "${name}" OWNER "${role}"`);
      created.push(name);
      const testUrl = new URL(adminUrl);
      testUrl.username = role;
      testUrl.password = password;
      testUrl.pathname = `/${name}`;
      const env = { ...process.env, NODE_ENV: "test", APP_ENV: "test", TEST_DATABASE_URL: testUrl.toString() };
      delete env.DATABASE_URL;
      delete env.DATABASE_PATH;
      delete env.DB_DRIVER;
      delete env.AXYRON_TEST_DATABASE_URL;

      const result = await run(process.execPath, target.args, env, (child) => { currentChild = child; });
      currentChild = null;
      const counts = parseCounts(result.output);
      for (const key of Object.keys(totals)) totals[key] += counts[key];
      const ok = result.code === 0 && counts.fail === 0;
      console.log(`${ok ? "PASS" : "FAIL"} ${target.workspace} ${path.relative(repoRoot, target.file)} tests=${counts.tests} pass=${counts.pass} fail=${counts.fail} skipped=${counts.skipped}`);
      if (!ok) {
        failures.push({ target, result, counts });
        process.stdout.write(result.output);
      }
      if (aborted) break;
    }
  } finally {
    currentChild = null;
    for (const name of created) {
      if (keep) { console.log(`kept database ${name}`); continue; }
      try { await client.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); }
      catch (error) { console.error(`cleanup_failed:${name}:${error instanceof Error ? error.message : String(error)}`); }
    }
    for (const role of createdRoles) {
      if (keep) { console.log(`kept role ${role}`); continue; }
      try { await client.query(`DROP ROLE IF EXISTS "${role}"`); }
      catch (error) { console.error(`role_cleanup_failed:${role}:${error instanceof Error ? error.message : String(error)}`); }
    }
    await client.end().catch(() => {});
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }

  console.log(`TOTAL tests=${totals.tests} pass=${totals.pass} fail=${totals.fail} skipped=${totals.skipped}`);
  if (aborted) { console.error("aborted"); process.exit(130); }
  if (failures.length > 0) process.exit(1);
  process.exit(totals.fail === 0 && totals.skipped === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
});
