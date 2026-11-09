import pg from "pg";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "./migrate-postgres.ts";

export type PgPool = pg.Pool;

export async function connectPostgres(databaseUrl = process.env.DATABASE_URL || ""): Promise<{ pool: PgPool; close: () => Promise<void> }> {
  if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) throw new Error("postgres_database_url_required");
  const pool = new pg.Pool({ connectionString: databaseUrl, max: Number(process.env.PG_POOL_MAX || 10), connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS || 10000) });
  await pool.query("SELECT 1");
  return { pool, close: () => pool.end() };
}

export async function migratePostgres(databaseUrl: string, opts: { migrationDir?: string; unsafe?: boolean } = {}) {
  if (opts.unsafe && process.env.ALLOW_UNSAFE_DB_TEST_URL !== "true") throw new Error("unsafe_migration_requires_explicit_env");
  const pool = opts.unsafe ? new pg.Pool({ connectionString: databaseUrl }) : await createIsolatedPgPool(databaseUrl);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations(opts.migrationDir));
  } finally {
    await pool.end();
  }
}

export { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool };
