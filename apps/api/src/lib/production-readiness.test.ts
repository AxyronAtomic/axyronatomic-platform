import assert from "node:assert/strict";
import test from "node:test";
import { buildProductionReadinessReport } from "./production-readiness.ts";

function baseEnv(): Record<string, string> {
  return {
    APP_ENV: "production",
    DATABASE_URL: "postgres://app:secret@db.example/axyron",
    DB_DRIVER: "postgres",
    AXYRON_AUTHORIZED_MODEL_REF: "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE",
    AXYRON_MODEL_REVISION: "b".repeat(40),
    AXYRON_MODEL_FORMAT: "pytorch-native-checkpoint",
    AXYRON_MODEL_RUNTIME: "atomic-native-checkpoint",
    AXYRON_AUTHORIZED_MODEL_SHA256: "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578",
    AXYRON_MODEL_CONTEXT_LENGTH: "2048",
    MAX_TOKENS_HARD: "256",
    ALLOW_PAID_GPU_EXECUTION: "false",
    CORS_ORIGIN: "https://axyronatomic.com",
    TRUST_PROXY_HEADERS: "true",
    EMAIL_PROVIDER: "resend",
    EMAIL_FROM: "noreply@axyronatomic.com",
    EMAIL_API_KEY: "re_test_key",
    APP_BASE_URL: "https://axyronatomic.com",
    OBJECT_STORAGE_DRIVER: "memory",
  };
}

test("production readiness report exposes blocking gates without secrets", async () => {
  const report = await buildProductionReadinessReport(baseEnv());
  assert.equal(report.environment, "production");
  assert.ok(report.checks.some(c => c.id === "postgresql" && c.status === "pass"));
  assert.ok(report.checks.some(c => c.id === "authorized_model" && c.status === "pass"));
  assert.ok(report.checks.some(c => c.id === "object_storage" && c.status === "fail"));
  assert.ok(!JSON.stringify(report).includes("re_test_key"));
});

test("non-production readiness does not turn development storage into a blocking failure", async () => {
  const env = baseEnv();
  env.APP_ENV = "development";
  env.NODE_ENV = "development";
  env.OBJECT_STORAGE_DRIVER = "memory";
  const report = await buildProductionReadinessReport(env);
  assert.equal(report.environment, "non_production");
  assert.equal(report.ready, true);
  assert.ok(report.checks.some(c => c.id === "object_storage" && c.status === "warn"));
});

test("production readiness blocks mutable model revisions", async () => {
  const env = baseEnv();
  env.AXYRON_MODEL_REVISION = "main";
  const report = await buildProductionReadinessReport(env);
  const model = report.checks.find(c => c.id === "authorized_model");
  assert.equal(model?.status, "fail");
  assert.equal(report.ready, false);
});
