import {
  createDb,
  migrateSchema,
  initDbRuntime,
  resolveDbMode,
  closeDbRuntime,
  createSqliteAeeUnitOfWorkFactory,
  createPostgresAeeUnitOfWorkFactory,
  createSqliteGovernanceStore,
  createPostgresGovernanceStore,
  type DbRuntime,
  type PostgresAeeUnitOfWorkFactory,
  type SqliteAeeUnitOfWorkFactory,
} from "@axyron/db";
import type { GovernanceStore } from "@axyron/aee-contracts";

let runtime: DbRuntime | null = null;
let initPromise: Promise<DbRuntime> | null = null;
let sqliteState: ReturnType<typeof createDb> | null = null;
let aeeUnitOfWorkFactory: SqliteAeeUnitOfWorkFactory | PostgresAeeUnitOfWorkFactory | null = null;
let governanceStore: GovernanceStore | null = null;
let runtimeManagedByDbRuntime = false;
let closePromise: Promise<void> | null = null;

export async function initState(): Promise<DbRuntime> {
  if (closePromise) await closePromise;
  if (runtime) return runtime;
  if (initPromise) return initPromise;

  const pending = (async () => {
    const initialized = await initDbRuntime(process.env as any);
    runtime = initialized;
    runtimeManagedByDbRuntime = true;
    if (initialized.mode === "sqlite" && initialized.sqlite) {
      sqliteState = { db: initialized.db, sqlite: initialized.sqlite, dbPath: initialized.dbPath || "" };
    }
    return initialized;
  })();
  initPromise = pending;
  try {
    const initialized = await pending;
    if (closePromise) {
      // A shutdown may have started while initialization was in flight. Do
      // not hand a caller a runtime that is already being closed.
      if (initPromise === pending) initPromise = null;
      await closePromise;
      return initState();
    }
    return initialized;
  } finally {
    if (initPromise === pending) initPromise = null;
  }
}

export function getAeeUnitOfWorkFactory(): SqliteAeeUnitOfWorkFactory | PostgresAeeUnitOfWorkFactory {
  if (closePromise) throw new Error("database_runtime_closing");
  if (!runtime) {
    throw new Error("database_runtime_not_initialized");
  }
  if (aeeUnitOfWorkFactory) return aeeUnitOfWorkFactory;
  if (runtime.mode === "postgres") {
    if (!runtime.pg) throw new Error("aee_postgres_pool_unavailable");
    aeeUnitOfWorkFactory = createPostgresAeeUnitOfWorkFactory(runtime.pg);
    return aeeUnitOfWorkFactory;
  }
  if (!runtime.sqlite) throw new Error("aee_sqlite_runtime_unavailable");
  aeeUnitOfWorkFactory = createSqliteAeeUnitOfWorkFactory(runtime.sqlite);
  return aeeUnitOfWorkFactory;
}

export async function getGovernanceStore(): Promise<GovernanceStore> {
  if (closePromise) throw new Error("database_runtime_closing");
  if (governanceStore) return governanceStore;
  const rt = await initState();
  if (rt.mode === "postgres") {
    if (!rt.pg) throw new Error("governance_postgres_pool_unavailable");
    governanceStore = createPostgresGovernanceStore(rt.pg);
    return governanceStore;
  }
  if (!rt.sqlite) throw new Error("governance_sqlite_runtime_unavailable");
  governanceStore = createSqliteGovernanceStore(rt.sqlite);
  return governanceStore;
}

function getSqliteState() {
  if (closePromise) throw new Error("database_runtime_closing");
  if (initPromise && !runtime) throw new Error("database_runtime_initializing");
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

  const pendingInit = initPromise;
  const closing = (async () => {
    // If shutdown races startup, wait for the in-flight initializer so the
    // newly-created pool/SQLite handle cannot escape cleanup.
    if (pendingInit) {
      try {
        await pendingInit;
      } catch {
        // Initialization already failed; there is no runtime to close.
      }
    }

    const currentRuntime = runtime;
    const currentAeeFactory = aeeUnitOfWorkFactory;
    const managedByDbRuntime = runtimeManagedByDbRuntime;

    try {
      if (currentAeeFactory) await currentAeeFactory.close();
    } finally {
      try {
        if (managedByDbRuntime) await closeDbRuntime();
        else if (currentRuntime) await currentRuntime.close();
      } finally {
        if (runtime === currentRuntime) {
          aeeUnitOfWorkFactory = null;
          governanceStore = null;
          sqliteState = null;
          runtime = null;
          runtimeManagedByDbRuntime = false;
        }
      }
    }
  })();

  closePromise = closing;
  try {
    await closing;
  } finally {
    if (closePromise === closing) closePromise = null;
  }
}
