import {
  createDb,
  migrateSchema,
  initDbRuntime,
  resolveDbMode,
  closeDbRuntime,
  createSqliteAeeUnitOfWorkFactory,
  type DbRuntime,
  type SqliteAeeUnitOfWorkFactory,
} from "@axyron/db";

let runtime: DbRuntime | null = null;
let sqliteState: ReturnType<typeof createDb> | null = null;
let aeeUnitOfWorkFactory: SqliteAeeUnitOfWorkFactory | null = null;
let runtimeManagedByDbRuntime = false;
let closePromise: Promise<void> | null = null;

export async function initState(): Promise<DbRuntime> {
  if (closePromise) await closePromise;
  if (runtime) return runtime;
  runtime = await initDbRuntime(process.env as any);
  runtimeManagedByDbRuntime = true;
  if (runtime.mode === "sqlite" && runtime.sqlite) {
    sqliteState = { db: runtime.db, sqlite: runtime.sqlite, dbPath: runtime.dbPath || "" };
  }
  return runtime;
}

export function getAeeUnitOfWorkFactory(): SqliteAeeUnitOfWorkFactory {
  if (closePromise) throw new Error("database_runtime_closing");
  if (!runtime) {
    const mode = resolveDbMode(process.env as any);
    if (mode === "postgres") throw new Error("aee_postgres_adapter_not_implemented");
    throw new Error("database_runtime_not_initialized");
  }
  if (runtime.mode === "postgres") throw new Error("aee_postgres_adapter_not_implemented");
  if (!runtime.sqlite) throw new Error("aee_sqlite_runtime_unavailable");
  if (!aeeUnitOfWorkFactory) {
    aeeUnitOfWorkFactory = createSqliteAeeUnitOfWorkFactory(runtime.sqlite);
  }
  return aeeUnitOfWorkFactory;
}

function getSqliteState() {
  if (closePromise) throw new Error("database_runtime_closing");
  if (sqliteState) return sqliteState;
  const mode = resolveDbMode(process.env as any);
  if (mode === "postgres") throw new Error("postgres_runtime_requires_initState_before_use");
  const localState = createDb(process.env.DATABASE_URL?.replace(/^file:/, "") || process.env.DATABASE_PATH || "./data/dev.sqlite");
  sqliteState = localState;
  migrateSchema(localState.sqlite);
  runtimeManagedByDbRuntime = false;
  runtime = {
    mode: "sqlite",
    db: localState.db,
    sqlite: localState.sqlite,
    pg: null,
    dbPath: localState.dbPath,
    close: async () => { try { localState.sqlite.close(); } catch {} },
  };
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

export async function closeState(): Promise<void> {
  if (closePromise) return closePromise;

  const currentRuntime = runtime;
  const currentAeeFactory = aeeUnitOfWorkFactory;
  const managedByDbRuntime = runtimeManagedByDbRuntime;

  closePromise = (async () => {
    try {
      if (currentAeeFactory) await currentAeeFactory.close();
    } finally {
      try {
        if (managedByDbRuntime) await closeDbRuntime();
        else if (currentRuntime) await currentRuntime.close();
      } finally {
        if (runtime === currentRuntime) {
          aeeUnitOfWorkFactory = null;
          sqliteState = null;
          runtime = null;
          runtimeManagedByDbRuntime = false;
        }
      }
    }
  })();

  try {
    await closePromise;
  } finally {
    closePromise = null;
  }
}
