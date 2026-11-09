import pg from "pg";
import { loadCorePgMigrations, migratePostgresPool } from "./migrate-postgres.ts";
export type PgPool = pg.Pool;
export async function connectPostgres(databaseUrl = process.env.DATABASE_URL || ""): Promise<{ pool: PgPool; close: () => Promise<void> }> {
  if (!databaseUrl || !/^postgres(ql)?:\/\//i.test(databaseUrl)) throw new Error("postgres_database_url_required");
  const pool = new pg.Pool({ connectionString: databaseUrl, max: Number(process.env.PG_POOL_MAX || 10), connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS || 10000) });
  await pool.query("SELECT 1");
  return { pool, close: () => pool.end() };
}
export async function migratePostgres(databaseUrl: string, opts: { migrationDir?: string } = {}) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  try { await migratePostgresPool(pool, loadCorePgMigrations(opts.migrationDir)); } finally { await pool.end(); }
}
export { loadCorePgMigrations, migratePostgresPool };
