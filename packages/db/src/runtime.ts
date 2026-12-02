import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import * as schema from "./schema.ts";
import { migrateSchema } from "./migrator.ts";
import { loadCorePgMigrations, migratePostgresPool } from "./migrate-postgres.ts";

export type DbMode = "sqlite" | "postgres";
export type AppDb = ReturnType<typeof drizzle<typeof schema>>;
export interface DbRuntime {
  mode: DbMode;
  db: AppDb; // SQLite/Drizzle handle for legacy sync paths; null when PostgreSQL is authoritative
  sqlite: Database.Database | null;
  pg: pg.Pool | null;
  dbPath?: string;
  close(): Promise<void>;
}

let runtime: DbRuntime | null = null;

export function resolveDbMode(env = process.env): DbMode {
  const explicit = String(env.DB_DRIVER || "").toLowerCase();
  if (explicit === "postgres" || explicit === "postgresql") return "postgres";
  if (explicit === "sqlite") return "sqlite";
  const url = String(env.DATABASE_URL || "");
  if (/^postgres(ql)?:\/\//i.test(url)) return "postgres";
  return "sqlite";
}

function createSqlite(dbPath: string): DbRuntime {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const sqlite = new Database(dbPath);
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  (db as any)._sqlite = sqlite;
  (db as any)._dbPath = dbPath;
  migrateSchema(sqlite);
  return { mode: "sqlite", db, sqlite, pg: null, dbPath, close: async () => { try { sqlite.close(); } catch {} } };
}

async function createPostgres(databaseUrl: string): Promise<DbRuntime> {
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) throw new Error("postgres_database_url_required");
  const statementTimeoutMs = Math.max(1000, Number(process.env.PG_STATEMENT_TIMEOUT_MS || 30000));
  const lockTimeoutMs = Math.max(1000, Number(process.env.PG_LOCK_TIMEOUT_MS || 5000));
  if (!Number.isSafeInteger(statementTimeoutMs) || statementTimeoutMs < 1000 || statementTimeoutMs > 300000) {
    throw new Error("invalid_pg_statement_timeout");
  }
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 1000 || lockTimeoutMs > 60000) {
    throw new Error("invalid_pg_lock_timeout");
  }
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: Math.max(1, Number(process.env.PG_POOL_MAX || 10)),
    connectionTimeoutMillis: Math.max(1000, Number(process.env.PG_CONNECT_TIMEOUT_MS || 10000)),
    idleTimeoutMillis: Math.max(1000, Number(process.env.PG_IDLE_TIMEOUT_MS || 30000)),
    statement_timeout: statementTimeoutMs,
    lock_timeout: lockTimeoutMs,
  });

  // node-postgres emits errors from idle clients through the pool. Register the
  // listener before the first query so a transient server/network error cannot
  // become an unhandled EventEmitter error that terminates the API process.
  pool.on("error", (error: any) => {
    console.error("[postgres] idle client error", {
      code: typeof error?.code === "string" ? error.code : undefined,
      name: typeof error?.name === "string" ? error.name : "Error",
    });
  });

  try {
    await pool.query("SELECT 1");
  } catch (e: any) {
    try { await pool.end(); } catch {}
    throw new Error(`postgres_unavailable:${e?.message || e}`);
  }
  try {
    const dir = process.env.PG_MIGRATIONS_DIR || path.resolve(process.cwd(), "packages/db/migrations/sql");
    await migratePostgresPool(pool, loadCorePgMigrations(dir));
  } catch (e: any) {
    try { await pool.end(); } catch {}
    throw new Error(`postgres_migration_failed:${e?.message || e}`);
  }
  // PostgreSQL authoritative runtime: no silent SQLite fallback.
  const db = null as any;
  return { mode: "postgres", db, sqlite: null, pg: pool, close: async () => { try { await pool.end(); } catch {} } };
}

export async function initDbRuntime(env = process.env): Promise<DbRuntime> {
  if (runtime) return runtime;
  const mode = resolveDbMode(env);
  if (mode === "postgres") { runtime = await createPostgres(String(env.DATABASE_URL || "")); return runtime; }
  const dbPath = String(env.DATABASE_URL || "").replace(/^file:/, "") || String(env.DATABASE_PATH || "./data/dev.sqlite");
  runtime = createSqlite(dbPath);
  return runtime;
}

export function initDbRuntimeSync(env = process.env): DbRuntime {
  if (runtime) return runtime;
  const mode = resolveDbMode(env);
  if (mode === "postgres") throw new Error("postgres_runtime_requires_async_init_use_initDbRuntime");
  const dbPath = String(env.DATABASE_URL || "").replace(/^file:/, "") || String(env.DATABASE_PATH || "./data/dev.sqlite");
  runtime = createSqlite(dbPath);
  return runtime;
}

export function getDbRuntime(): DbRuntime {
  if (!runtime) return initDbRuntimeSync();
  return runtime;
}

export async function closeDbRuntime() {
  if (runtime) await runtime.close();
  runtime = null;
}
