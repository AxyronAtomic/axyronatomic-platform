import type { DbRuntime } from "@axyron/db";

/**
 * Cloud production must never silently fall back to ephemeral/local SQLite.
 * Local development and tests retain the existing SQLite adapter unchanged.
 */
export function assertProductionPersistence(env: Record<string, string | undefined>, runtime: Pick<DbRuntime, "mode">) {
  const production = String(env.APP_ENV || "").toLowerCase() === "production";
  if (!production) return;
  const databaseUrl = String(env.DATABASE_URL || "");
  if (runtime.mode !== "postgres" || !/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    throw new Error("production_requires_managed_postgres_no_sqlite_or_local_filesystem_fallback");
  }
}
