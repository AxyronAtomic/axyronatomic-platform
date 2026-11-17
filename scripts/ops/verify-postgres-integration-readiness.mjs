#!/usr/bin/env node
/**
 * Read-only readiness probe for guarded PostgreSQL integration testing.
 * No data mutations, no DB creation/drop, no external network calls beyond the
 * configured PostgreSQL endpoint. Intended for authorized isolated environments.
 *
 * Usage:
 *   TEST_DATABASE_URL=postgresql://... node scripts/ops/verify-postgres-integration-readiness.mjs
 *   POSTGRES_TEST_ADMIN_URL=postgresql://... node scripts/ops/verify-postgres-integration-readiness.mjs --admin
 */
import pg from "pg";

const adminMode = process.argv.includes("--admin");
const envName = adminMode ? "POSTGRES_TEST_ADMIN_URL" : (process.env.TEST_DATABASE_URL ? "TEST_DATABASE_URL" : "AXYRON_TEST_DATABASE_URL");
const url = process.env[envName] || (adminMode ? "" : (process.env.AXYRON_TEST_DATABASE_URL || ""));

function redact(raw) {
  try { const u = new URL(raw); if (u.password) u.password = "***"; return u.toString(); } catch { return "<invalid-url>"; }
}

if (!url) {
  console.error(`Missing ${adminMode ? "POSTGRES_TEST_ADMIN_URL" : "TEST_DATABASE_URL/AXYRON_TEST_DATABASE_URL"}`);
  process.exit(2);
}

(async () => {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5000, statement_timeout: 5000 });
  try {
    await client.connect();
    const r = await client.query("SELECT 1 AS ok, current_database() AS db, current_user AS usr, version() AS version");
    const row = r.rows[0] || {};
    console.log(JSON.stringify({ ok: true, mode: adminMode ? "admin" : "test", target: redact(url), db: row.db, user: row.usr, postgres: String(row.version || "").split(",")[0] }, null, 2));
    await client.end();
    process.exit(0);
  } catch (e) {
    try { await client.end(); } catch {}
    console.error(JSON.stringify({ ok: false, mode: adminMode ? "admin" : "test", target: redact(url), error: e instanceof Error ? e.message : String(e) }, null, 2));
    process.exit(1);
  }
})();
