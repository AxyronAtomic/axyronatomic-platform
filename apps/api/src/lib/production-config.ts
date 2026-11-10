import type { DbRuntime } from "@axyron/db";

/**
 * Reject an unsafe production configuration before initDbRuntime can create
 * a local SQLite file. Keep SQLite available for development and tests.
 */
export function assertProductionPersistenceConfiguration(env: Record<string, string | undefined>) {
  if (String(env.APP_ENV || "").toLowerCase() !== "production") return;
  const driver = String(env.DB_DRIVER || "").toLowerCase();
  const databaseUrl = String(env.DATABASE_URL || "");
  const postgresSelected = driver === "postgres" || driver === "postgresql" || /^postgres(ql)?:\/\//i.test(databaseUrl);
  if (!postgresSelected || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    throw new Error("production_requires_managed_postgres_no_sqlite_or_local_filesystem_fallback");
  }
}

/** Verify the initialized runtime matches the already-validated production configuration. */
export function assertProductionPersistenceRuntime(env: Record<string, string | undefined>, runtime: Pick<DbRuntime, "mode">) {
  if (String(env.APP_ENV || "").toLowerCase() !== "production") return;
  if (runtime.mode !== "postgres") {
    throw new Error("production_runtime_must_be_postgres");
  }
}

// Backwards-compatible alias for existing imports/tests.
export const assertProductionPersistence = (env: Record<string, string | undefined>, runtime: Pick<DbRuntime, "mode">) => {
  assertProductionPersistenceConfiguration(env);
  assertProductionPersistenceRuntime(env, runtime);
};
