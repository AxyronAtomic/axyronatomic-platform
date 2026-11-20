import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";

export interface PgMigration { id: string; sql: string }

export function loadCorePgMigrations(dir = path.resolve(process.cwd(), "packages/db/migrations/sql")): PgMigration[] {
  if (!fs.existsSync(dir)) dir = path.resolve(import.meta.dirname ?? process.cwd(), "../migrations/sql");
  const files = fs.readdirSync(dir).filter(f => /^\d+_.+\.sql$/i.test(f)).sort();
  return files.map(f => ({ id: f.replace(/\.sql$/i, ""), sql: fs.readFileSync(path.join(dir, f), "utf8") }));
}

function assertIsolatedTestUrl(url: string) {
  if (process.env.ALLOW_UNSAFE_DB_TEST_URL === "true") return;
  const u = new URL(url);
  const host = (u.hostname || "").toLowerCase();
  const db = (u.pathname || "").replace(/^\//, "").toLowerCase();
  const okHost = ["localhost", "127.0.0.1", "::1", "postgres"].includes(host) || host.endsWith(".internal") || host.includes("test");
  const okDb = /(test|ci|local|dev|tmp|smoke)/.test(db) || process.env.CI === "true";
  if (!okHost && !okDb) throw new Error(`refusing_migrations_on_unverified_database_host:${host}`);
}

const MIGRATION_LOCK_KEY = "axyron_schema_migrations";

export async function migratePostgresPool(pool: pg.Pool, migrations: PgMigration[], opts: { allowUnsafeUrl?: boolean } = {}) {
  const c = await pool.connect();
  let locked = false;
  try {
    await c.query("SELECT pg_advisory_lock(hashtext($1))", [MIGRATION_LOCK_KEY]);
    locked = true;
    await c.query("CREATE TABLE IF NOT EXISTS schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
    for (const m of migrations) {
      const seen = await c.query("SELECT 1 FROM schema_migrations WHERE id=$1", [m.id]);
      if (seen.rowCount) continue;
      await c.query("BEGIN");
      try {
        await c.query(m.sql);
        await c.query("INSERT INTO schema_migrations (id) VALUES ($1)", [m.id]);
        await c.query("COMMIT");
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      }
    }
  } finally {
    if (locked) await c.query("SELECT pg_advisory_unlock(hashtext($1))", [MIGRATION_LOCK_KEY]).catch(() => {});
    c.release();
  }
}

export async function createIsolatedPgPool(databaseUrl: string) {
  assertIsolatedTestUrl(databaseUrl);
  const schema = `test_${randomUUID().replace(/-/g, "")}`;
  const admin = new pg.Client({ connectionString: databaseUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
  } finally {
    await admin.end();
  }
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: Math.max(2, Number(process.env.PG_POOL_MAX || 4)),
    connectionTimeoutMillis: 5000,
    options: `-c search_path=${schema}`,
  });
  const end = pool.end.bind(pool);
  pool.end = (async () => {
    await end();
    const cleanup = new pg.Client({ connectionString: databaseUrl });
    await cleanup.connect();
    try {
      await cleanup.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    } finally {
      await cleanup.end();
    }
  }) as typeof pool.end;
  return pool;
}
