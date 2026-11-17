import type { DbRuntime } from "@axyron/db";
import { EnvironmentSecretProvider, SecretManager } from "./secrets.ts";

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

/** Production auth secrets must be supplied by the selected secret provider. */
export async function assertProductionSecrets(
  env: Record<string, string | undefined>,
  manager = new SecretManager(new EnvironmentSecretProvider(env)),
) {
  if (String(env.APP_ENV || "").toLowerCase() !== "production") return;
  for (const name of ["SESSION_SECRET", "JWT_SECRET"]) {
    const secret = await manager.require(name);
    if (secret.value.length < 32 || /^(replace|changeme|password|secret)/i.test(secret.value)) {
      throw new Error(`production_secret_is_weak_or_placeholder:${name}`);
    }
  }
}

/** Reject insecure production CORS/origin configuration. */
export function assertProductionSecurityConfiguration(env: Record<string, string | undefined>) {
  if (String(env.APP_ENV || "").toLowerCase() !== "production") return;
  const cors = String(env.CORS_ORIGIN || "").trim();
  if (cors === "*") throw new Error("production_cors_origin_must_not_be_wildcard");
  // If explicitly set, require an https origin (localhost allowed only for controlled internal cases).
  if (cors) {
    let u: URL;
    try {
      u = new URL(cors);
    } catch {
      throw new Error("production_cors_origin_invalid");
    }
    if (u.protocol !== "https:" && u.hostname !== "localhost" && u.hostname !== "127.0.0.1") {
      throw new Error("production_cors_origin_must_use_https");
    }
  }
  if (env.TRUST_PROXY_HEADERS === "true" && env.APP_ENV === "production") {
    // Not a hard failure here, but require explicit awareness; deployment must ensure
    // the proxy strips client-supplied forwarding headers. Documented in ops.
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
