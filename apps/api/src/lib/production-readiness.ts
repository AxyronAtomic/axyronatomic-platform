import { isProductionEnvironment, isTruthyFlag } from "./env.ts";
import { getAuthorizedModelConfig, validateAuthorizedModelConfig } from "./model.ts";
import { checkObjectStorageReadiness } from "./object-storage.ts";

export type ProductionReadinessCheck = {
  id: string;
  status: "pass" | "fail" | "warn";
  blocking: boolean;
  detail: string;
};

export type ProductionReadinessReport = {
  ready: boolean;
  environment: "production" | "non_production";
  generatedAt: string;
  checks: ProductionReadinessCheck[];
  summary: { pass: number; fail: number; warn: number; blockingFailures: number };
};

function check(id: string, status: ProductionReadinessCheck["status"], blocking: boolean, detail: string): ProductionReadinessCheck {
  return { id, status, blocking, detail };
}

export async function buildProductionReadinessReport(env: Record<string, string | undefined> = process.env): Promise<ProductionReadinessReport> {
  const production = isProductionEnvironment(env);
  const checks: ProductionReadinessCheck[] = [];

  if (!production) {
    checks.push(check("environment", "warn", false, "APP_ENV/NODE_ENV is not production; production gates are reported without blocking this process."));
  } else {
    checks.push(check("environment", "pass", true, "Production environment explicitly selected."));
  }

  const databaseUrl = String(env.DATABASE_URL ?? "");
  const dbDriver = String(env.DB_DRIVER ?? "").trim().toLowerCase();
  const pgConfigured = /^postgres(ql)?:\/\//i.test(databaseUrl)
    && (!dbDriver || dbDriver === "postgres" || dbDriver === "postgresql");
  checks.push(check(
    "postgresql",
    pgConfigured ? "pass" : production ? "fail" : "warn",
    production,
    pgConfigured ? "Managed PostgreSQL configuration is present." : "Production requires a PostgreSQL DATABASE_URL and no SQLite driver.",
  ));

  const model = getAuthorizedModelConfig(env);
  const modelError = validateAuthorizedModelConfig(model, production);
  checks.push(check(
    "authorized_model",
    modelError ? (production ? "fail" : "warn") : "pass",
    production,
    modelError ? `Authorized model configuration is invalid: ${modelError}.` : "Authorized model identity, runtime, format and limits are valid.",
  ));

  const providerEnabled = isTruthyFlag(env.ALLOW_PAID_GPU_EXECUTION);
  checks.push(check(
    "gpu_execution_gate",
    providerEnabled ? "warn" : "pass",
    false,
    providerEnabled
      ? "Paid GPU execution is explicitly enabled; external provider/runtime validation is still required before declaring inference ready."
      : "Paid GPU execution remains fail-closed.",
  ));

  const cors = String(env.CORS_ORIGIN ?? "").trim();
  const corsSafe = Boolean(cors) && cors !== "*" && (() => {
    try {
      const u = new URL(cors);
      return u.protocol === "https:" || (!production && (u.hostname === "localhost" || u.hostname === "127.0.0.1"));
    } catch { return false; }
  })();
  checks.push(check(
    "cors",
    corsSafe ? "pass" : production ? "fail" : "warn",
    production,
    corsSafe ? "CORS origin is explicitly bounded." : "Production requires an explicit HTTPS CORS origin.",
  ));

  checks.push(check(
    "trusted_proxy",
    isTruthyFlag(env.TRUST_PROXY_HEADERS) ? "pass" : production ? "fail" : "warn",
    production,
    isTruthyFlag(env.TRUST_PROXY_HEADERS) ? "Trusted proxy headers are explicitly enabled." : "TRUST_PROXY_HEADERS=true is required for production edge-aware controls.",
  ));

  checks.push(check(
    "annual_credit_grants",
    isTruthyFlag(env.AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED) ? "pass" : production ? "fail" : "warn",
    production,
    isTruthyFlag(env.AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED)
      ? "Annual subscription monthly credit-grant maintenance is enabled."
      : "Annual plans require AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED=true in production.",
  ));

  const emailProvider = String(env.EMAIL_PROVIDER ?? "").trim().toLowerCase();
  const emailConfigured = emailProvider === "resend"
    && !isTruthyFlag(env.EMAIL_DELIVERY_DISABLED)
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(env.EMAIL_FROM ?? ""))
    && Boolean(String(env.EMAIL_API_KEY ?? "").trim())
    && (() => { try { const u = new URL(String(env.APP_BASE_URL ?? "")); return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash; } catch { return false; } })();
  checks.push(check(
    "email_delivery",
    emailConfigured ? "pass" : production ? "fail" : "warn",
    production,
    emailConfigured ? "Production email delivery configuration is complete." : "Production email delivery requires Resend, a valid sender, API key and HTTPS APP_BASE_URL.",
  ));

  let storageOk = false;
  try {
    const storage = await checkObjectStorageReadiness(env);
    storageOk = storage.ok;
  } catch {}
  const storageDriver = String(env.OBJECT_STORAGE_DRIVER ?? "").trim().toLowerCase();
  const durableStorage = storageDriver === "s3";
  const storageReady = storageOk && durableStorage;
  checks.push(check(
    "object_storage",
    storageReady ? "pass" : production ? "fail" : "warn",
    production,
    storageReady ? "Durable object storage readiness probe succeeded." : "Durable object storage is not reachable/configured for this runtime.",
  ));

  const failures = checks.filter(c => c.status === "fail" && c.blocking);
  const summary = {
    pass: checks.filter(c => c.status === "pass").length,
    fail: checks.filter(c => c.status === "fail").length,
    warn: checks.filter(c => c.status === "warn").length,
    blockingFailures: failures.length,
  };
  return {
    ready: failures.length === 0,
    environment: production ? "production" : "non_production",
    generatedAt: new Date().toISOString(),
    checks,
    summary,
  };
}
