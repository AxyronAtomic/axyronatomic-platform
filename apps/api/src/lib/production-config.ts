import type { DbRuntime } from "@axyron/db";
import { createObjectStorageProvider } from "@axyron/gpu-bridge";
import { EnvironmentSecretProvider, SecretManager } from "./secrets.ts";
import { isProductionEnvironment, isTruthyFlag } from "./env.ts";

/**
 * Reject an unsafe production configuration before initDbRuntime can create
 * a local SQLite file. Keep SQLite available for development and tests.
 */
export function assertProductionPersistenceConfiguration(env: Record<string, string | undefined>) {
  if (!isProductionEnvironment(env)) return;
  const driver = String(env.DB_DRIVER || "").trim().toLowerCase();
  const databaseUrl = String(env.DATABASE_URL || "");
  // An explicit non-PostgreSQL driver must never be rescued by a PostgreSQL URL;
  // resolveDbMode gives the explicit driver precedence and would create SQLite.
  if (driver && driver !== "postgres" && driver !== "postgresql") {
    throw new Error("production_requires_managed_postgres_no_sqlite_or_local_filesystem_fallback");
  }
  if (!/^postgres(ql)?:\/\//i.test(databaseUrl)) {
    throw new Error("production_requires_managed_postgres_no_sqlite_or_local_filesystem_fallback");
  }
}

/** Production auth secrets must be supplied by the selected secret provider. */
export async function assertProductionSecrets(
  env: Record<string, string | undefined>,
  manager = new SecretManager(new EnvironmentSecretProvider(env)),
) {
  if (!isProductionEnvironment(env)) return;
  for (const name of ["SESSION_SECRET", "JWT_SECRET"]) {
    const secret = await manager.require(name);
    if (secret.value.length < 32 || /^(replace|changeme|password|secret)/i.test(secret.value)) {
      throw new Error(`production_secret_is_weak_or_placeholder:${name}`);
    }
  }
}

/** Reject insecure production CORS/origin configuration. */
export function assertProductionSecurityConfiguration(env: Record<string, string | undefined>) {
  if (!isProductionEnvironment(env)) return;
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
  if (!isTruthyFlag(env.TRUST_PROXY_HEADERS)) {
    throw new Error("production_requires_trusted_proxy_headers");
  }
  if (!isTruthyFlag(env.AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED)) {
    throw new Error("production_annual_credit_grants_scheduler_required");
  }
}

/** Production auth email delivery cannot be silently disabled or half-configured. */
export function assertProductionOAuthConfiguration(env: Record<string, string | undefined>) {
  if (!isProductionEnvironment(env)) return;
  for (const [name, value] of [
    ["GOOGLE_CLIENT_ID", env.GOOGLE_CLIENT_ID],
    ["GOOGLE_CLIENT_SECRET", env.GOOGLE_CLIENT_SECRET],
    ["AXYRON_GITHUB_CLIENT_ID", env.AXYRON_GITHUB_CLIENT_ID],
    ["AXYRON_GITHUB_CLIENT_SECRET", env.AXYRON_GITHUB_CLIENT_SECRET],
  ] as const) {
    const normalized = String(value ?? "").trim();
    if (!normalized || /^(replace|changeme|<)/i.test(normalized)) {
      throw new Error(`production_oauth_${name.toLowerCase()}_missing_or_placeholder`);
    }
  }
  for (const [name, fallback] of [
    ["WEB_APP_URL", "https://axyronatomic.com"],
    ["API_PUBLIC_URL", "https://api.axyronatomic.com"],
  ] as const) {
    const raw = String(env[name] ?? fallback).trim();
    let url: URL;
    try { url = new URL(raw); } catch { throw new Error(`production_oauth_${name.toLowerCase()}_invalid`); }
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
      throw new Error(`production_oauth_${name.toLowerCase()}_must_be_https_origin`);
    }
  }
}

export function assertProductionEmailConfiguration(env: Record<string, string | undefined>) {
  if (!isProductionEnvironment(env)) return;
  const provider = String(env.EMAIL_PROVIDER ?? "").trim().toLowerCase();
  if (provider !== "resend") {
    throw new Error("production_email_provider_must_be_resend");
  }
  if (isTruthyFlag(env.EMAIL_DELIVERY_DISABLED)) {
    throw new Error("production_email_delivery_cannot_be_disabled");
  }
  const from = String(env.EMAIL_FROM ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) {
    throw new Error("production_email_from_invalid");
  }
  const apiKey = String(env.EMAIL_API_KEY ?? "").trim();
  if (!apiKey || /^(replace|changeme|<)/i.test(apiKey)) {
    throw new Error("production_email_api_key_missing_or_placeholder");
  }
  const base = String(env.APP_BASE_URL ?? "").trim();
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    throw new Error("production_app_base_url_invalid");
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("production_app_base_url_must_be_https_origin");
  }
}

/** Verify the initialized runtime matches the already-validated production configuration. */
export function assertProductionPersistenceRuntime(env: Record<string, string | undefined>, runtime: Pick<DbRuntime, "mode">) {
  if (!isProductionEnvironment(env)) return;
  if (runtime.mode !== "postgres") {
    throw new Error("production_runtime_must_be_postgres");
  }
}

// Backwards-compatible alias for existing imports/tests.
export const assertProductionPersistence = (env: Record<string, string | undefined>, runtime: Pick<DbRuntime, "mode">) => {
  assertProductionPersistenceConfiguration(env);
  assertProductionPersistenceRuntime(env, runtime);
};


/** Production artifact storage must be an explicitly configured durable provider. */
/** Production billing must have a real server-side QvaPay merchant configuration. */
export function assertProductionBillingConfiguration(
  env: Record<string, string | undefined>,
) {
  if (!isProductionEnvironment(env)) return;
  const appId = String(env.QVPAY_APP_ID ?? "").trim();
  const appSecret = String(env.QVPAY_APP_SECRET ?? "").trim();
  if (!appId || /^(replace|changeme|<)/i.test(appId)) throw new Error("production_qvapay_app_id_missing_or_placeholder");
  if (!appSecret || /^(replace|changeme|<)/i.test(appSecret)) throw new Error("production_qvapay_app_secret_missing_or_placeholder");
  const callback = String(env.QVPAY_WEBHOOK_CALLBACK_URL ?? "").trim();
  let url: URL;
  try { url = new URL(callback); } catch { throw new Error("production_qvapay_webhook_callback_invalid"); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("production_qvapay_webhook_callback_must_be_https_origin");
  }
  const cents = Number(env.CREDITS_PRICE_CENTS_PER_CREDIT ?? 0);
  if (!Number.isFinite(cents) || cents <= 0 || cents > 100000) {
    throw new Error("production_credit_price_invalid");
  }
}

/** Paid inference must have a complete provider/runtime chain before startup. */
export function assertProductionInferenceConfiguration(
  env: Record<string, string | undefined>,
) {
  if (!isProductionEnvironment(env)) return;
  if (!isTruthyFlag(env.ALLOW_PAID_GPU_EXECUTION)) return;
  const nanoKey = String(env.NANOGPT_API_KEY ?? "").trim();
  if (!nanoKey || /^(replace|changeme|<)/i.test(nanoKey)) throw new Error("production_nanogpt_api_key_missing_or_placeholder");
  const nanoBase = String(env.NANOGPT_API_BASE ?? "").trim();
  if (nanoBase) {
    let nanoUrl: URL;
    try { nanoUrl = new URL(nanoBase); } catch { throw new Error("production_nanogpt_api_base_invalid"); }
    if (nanoUrl.protocol !== "https:" || nanoUrl.username || nanoUrl.password || nanoUrl.search || nanoUrl.hash) {
      throw new Error("production_nanogpt_api_base_must_be_secure_origin");
    }
  }
  const maxCost = Number(env.NANOGPT_MAX_COST_USD_PER_REQUEST ?? 0);
  if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error("production_nanogpt_request_cost_cap_invalid");
  const runtimeUrl = String(env.INFERENCE_RUNTIME_URL ?? "").trim();
  let url: URL;
  try { url = new URL(runtimeUrl); } catch { throw new Error("production_inference_runtime_url_invalid"); }
  const privateRailwayHttp = url.protocol === "http:" && url.hostname.endsWith(".railway.internal");
  if (url.protocol !== "https:" && !privateRailwayHttp) throw new Error("production_inference_runtime_url_must_be_https_or_private_railway");
  if (url.username || url.password || url.search || url.hash) throw new Error("production_inference_runtime_url_must_not_contain_credentials_query_or_fragment");
  const runtimeToken = String(env.AXYRON_RUNTIME_BEARER_TOKEN ?? "").trim();
  if (runtimeToken.length < 32 || /^(replace|changeme|<)/i.test(runtimeToken)) throw new Error("production_inference_runtime_token_missing_or_weak");
  if (!String(env.GPU_BRIDGE_WORKER_SESSION_ID ?? "").trim()) throw new Error("production_gpu_bridge_worker_session_missing");
}

export function assertProductionObjectStorageConfiguration(
  env: Record<string, string | undefined>,
) {
  if (!isProductionEnvironment(env)) return;
  // Constructing the provider validates driver, endpoint, bucket, credentials and TLS
  // without performing a network request or logging secret material.
  createObjectStorageProvider(env);
}
