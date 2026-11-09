import { createDb, migrateSchema, initDbRuntime, resolveDbMode, type DbRuntime } from "@axyron/db";

let runtime: DbRuntime | null = null;
let sqliteState: ReturnType<typeof createDb> | null = null;

export async function initState(): Promise<DbRuntime> {
  if (runtime) return runtime;
  runtime = await initDbRuntime(process.env as any);
  if (runtime.mode === "sqlite" && runtime.sqlite) sqliteState = { db: runtime.db, sqlite: runtime.sqlite, dbPath: runtime.dbPath || "" };
  return runtime;
}

function getSqliteState() {
  if (sqliteState) return sqliteState;
  const mode = resolveDbMode(process.env as any);
  if (mode === "postgres") throw new Error("postgres_runtime_requires_initState_before_use");
  sqliteState = createDb(process.env.DATABASE_URL?.replace(/^file:/, "") || process.env.DATABASE_PATH || "./data/dev.sqlite");
  migrateSchema(sqliteState.sqlite);
  runtime = { mode: "sqlite", db: sqliteState.db, sqlite: sqliteState.sqlite, pg: null, dbPath: sqliteState.dbPath, close: async () => { try { sqliteState?.sqlite.close(); } catch {} } };
  return sqliteState;
}

export const state = new Proxy({} as any, {
  get(_t, prop) {
    if (prop === "runtime") return runtime;
    if (prop === "mode") return runtime?.mode ?? resolveDbMode(process.env as any);
    if (prop === "pg") { if (!runtime?.pg) throw new Error("postgres_pool_not_initialized"); return runtime.pg; }
    const s = getSqliteState();
    if (prop === "db") return s.db;
    if (prop === "sqlite") return s.sqlite;
    if (prop === "dbPath") return s.dbPath;
    return (s as any)[prop];
  },
});

export function getDb() { return getSqliteState().db; }
export function getPg() { if (!runtime?.pg) throw new Error("postgres_pool_not_initialized"); return runtime.pg; }
export function getRuntime() { return runtime; }
export function isPostgresRuntime() { return (runtime?.mode ?? resolveDbMode(process.env as any)) === "postgres"; }
