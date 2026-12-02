import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProductionPersistence,
  assertProductionEmailConfiguration,
  assertProductionBillingConfiguration,
  assertProductionInferenceConfiguration,
  assertProductionOAuthConfiguration,
  assertProductionObjectStorageConfiguration,
  assertProductionPersistenceConfiguration,
  assertProductionPersistenceRuntime,
  assertProductionSecrets,
  assertProductionSecurityConfiguration,
} from "./production-config.ts";
import { SecretManager } from "./secrets.ts";

test("development and tests retain SQLite compatibility", async () => {
  assert.doesNotThrow(() => assertProductionPersistenceConfiguration({ APP_ENV: "development" }));
  assert.doesNotThrow(() => assertProductionPersistence({ APP_ENV: "test" }, { mode: "sqlite" }));
  await assert.doesNotReject(() => assertProductionSecrets({ APP_ENV: "test" }));
});

test("production rejects missing or local database configuration before initialization", () => {
  for (const env of [
    { APP_ENV: "production" },
    { APP_ENV: "production", DB_DRIVER: "sqlite", DATABASE_URL: "file:./data/app.sqlite" },
    { APP_ENV: "production", DATABASE_URL: "file:./data/app.sqlite" },
    { APP_ENV: "production", DB_DRIVER: "sqlite", DATABASE_URL: "postgresql://db.example/app" },
    { APP_ENV: "production", DB_DRIVER: "memory", DATABASE_URL: "postgresql://db.example/app" },
    { NODE_ENV: "production", DATABASE_URL: "file:./data/app.sqlite" },
  ]) {
    assert.throws(() => assertProductionPersistenceConfiguration(env), /production_requires_managed_postgres/);
  }
});

test("production requires PostgreSQL URL and PostgreSQL runtime", () => {
  const env = { APP_ENV: "production", DATABASE_URL: "postgresql://db.example/app" };
  assert.doesNotThrow(() => assertProductionPersistenceConfiguration(env));
  assert.doesNotThrow(() => assertProductionPersistenceConfiguration({
    NODE_ENV: "production", DB_DRIVER: "postgres", DATABASE_URL: "postgresql://db.example/app",
  }));
  assert.throws(() => assertProductionPersistenceRuntime(env, { mode: "sqlite" }), /production_runtime_must_be_postgres/);
  assert.doesNotThrow(() => assertProductionPersistence(env, { mode: "postgres" }));
});

test("production requires strong session and JWT secrets from the provider", async () => {
  const env = { APP_ENV: "production" };
  await assert.rejects(() => assertProductionSecrets(env), /required_secret_missing:SESSION_SECRET/);
  await assert.rejects(() => assertProductionSecrets({
    ...env, SESSION_SECRET: "replace-with-random-secret", JWT_SECRET: "x".repeat(40),
  }), /production_secret_is_weak_or_placeholder:SESSION_SECRET/);
  await assert.rejects(() => assertProductionSecrets({
    ...env, SESSION_SECRET: "s".repeat(40), JWT_SECRET: "short",
  }), /production_secret_is_weak_or_placeholder:JWT_SECRET/);
  const manager = new SecretManager({ get: async (name) => ({ value: `${name.toLowerCase()}-${"x".repeat(40)}`, version: "managed-v1" }) });
  await assert.doesNotReject(() => assertProductionSecrets(env, manager));
  await assert.rejects(() => assertProductionSecrets({ NODE_ENV: "production" }), /required_secret_missing:SESSION_SECRET/);
});

test("production rejects wildcard or invalid CORS origin", () => {
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "*" }), /production_cors_origin_must_not_be_wildcard/);
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "http://insecure.example" }), /production_cors_origin_must_use_https/);
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "not-a-url" }), /production_cors_origin_invalid/);
  assert.doesNotThrow(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "https://axyronatomic.com", TRUST_PROXY_HEADERS: "true", AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED: "true" }));
  assert.doesNotThrow(() => assertProductionSecurityConfiguration({ NODE_ENV: "production", TRUST_PROXY_HEADERS: "true", AXYRON_ANNUAL_CREDIT_GRANTS_ENABLED: "true" }));
  assert.doesNotThrow(() => assertProductionSecurityConfiguration({ APP_ENV: "development", CORS_ORIGIN: "*" }));
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production" }), /production_requires_trusted_proxy_headers/);
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", TRUST_PROXY_HEADERS: "false" }), /production_requires_trusted_proxy_headers/);
  assert.throws(() => assertProductionSecurityConfiguration({ NODE_ENV: "production" }), /production_requires_trusted_proxy_headers/);
});

test("production OAuth configuration requires both providers and secure callback origins", () => {
  const valid = {
    APP_ENV: "production",
    GOOGLE_CLIENT_ID: "google-client",
    GOOGLE_CLIENT_SECRET: "google-secret",
    AXYRON_GITHUB_CLIENT_ID: "github-client",
    AXYRON_GITHUB_CLIENT_SECRET: "github-secret",
  };
  assert.doesNotThrow(() => assertProductionOAuthConfiguration(valid));
  assert.throws(() => assertProductionOAuthConfiguration({ ...valid, GOOGLE_CLIENT_SECRET: "" }), /production_oauth_google_client_secret_missing_or_placeholder/);
  assert.throws(() => assertProductionOAuthConfiguration({ ...valid, AXYRON_GITHUB_CLIENT_ID: "replace-me" }), /production_oauth_axyron_github_client_id_missing_or_placeholder/);
  assert.throws(() => assertProductionOAuthConfiguration({ ...valid, API_PUBLIC_URL: "http://api.example.com" }), /production_oauth_api_public_url_must_be_https_origin/);
  assert.throws(() => assertProductionOAuthConfiguration({ ...valid, WEB_APP_URL: "https://user:pass@axyronatomic.com" }), /production_oauth_web_app_url_must_be_https_origin/);
});

test("production rejects missing, placeholder or insecure email delivery", () => {
  const valid = {
    APP_ENV: "production",
    EMAIL_PROVIDER: "resend",
    EMAIL_FROM: "noreply@axyronatomic.com",
    EMAIL_API_KEY: "re_live_configured_value",
    APP_BASE_URL: "https://axyronatomic.com",
  };
  assert.doesNotThrow(() => assertProductionEmailConfiguration(valid));
  assert.throws(() => assertProductionEmailConfiguration({ APP_ENV: "production" }), /production_email_provider_must_be_resend/);
  assert.throws(() => assertProductionEmailConfiguration({ ...valid, EMAIL_PROVIDER: "smtp" }), /production_email_provider_must_be_resend/);
  assert.throws(() => assertProductionEmailConfiguration({ ...valid, EMAIL_API_KEY: "replace-me" }), /production_email_api_key_missing_or_placeholder/);
  assert.throws(() => assertProductionEmailConfiguration({ ...valid, EMAIL_FROM: "invalid" }), /production_email_from_invalid/);
  assert.throws(() => assertProductionEmailConfiguration({ ...valid, APP_BASE_URL: "http://axyronatomic.com" }), /production_app_base_url_must_be_https_origin/);
  assert.throws(() => assertProductionEmailConfiguration({ ...valid, APP_BASE_URL: "https://axyronatomic.com/?next=evil" }), /production_app_base_url_must_be_https_origin/);
  assert.throws(() => assertProductionEmailConfiguration({ ...valid, EMAIL_DELIVERY_DISABLED: "true" }), /production_email_delivery_cannot_be_disabled/);
  assert.doesNotThrow(() => assertProductionEmailConfiguration({ APP_ENV: "development" }));
});


test("production requires durable object storage configuration", () => {
  assert.throws(
    () => assertProductionObjectStorageConfiguration({ APP_ENV: "production" }),
    /object_storage_driver_required_in_production/,
  );
  assert.throws(
    () => assertProductionObjectStorageConfiguration({ APP_ENV: "production", OBJECT_STORAGE_DRIVER: "memory" }),
    /object_storage_memory_forbidden_in_production/,
  );
  assert.throws(
    () => assertProductionObjectStorageConfiguration({
      APP_ENV: "production",
      OBJECT_STORAGE_DRIVER: "s3",
      S3_ENDPOINT: "https://objects.example.test",
      S3_BUCKET: "axyron-artifacts",
    }),
    /s3_credentials_required/,
  );
  assert.doesNotThrow(() => assertProductionObjectStorageConfiguration({
    APP_ENV: "development",
    OBJECT_STORAGE_DRIVER: "memory",
  }));
});


test("production billing requires server-side QvaPay configuration", () => {
  const valid = {
    APP_ENV: "production",
    QVPAY_APP_ID: "app-uuid",
    QVPAY_APP_SECRET: "live-secret",
    QVPAY_WEBHOOK_CALLBACK_URL: "https://api.axyronatomic.com/api/webhooks/qvapay",
    CREDITS_PRICE_CENTS_PER_CREDIT: "10",
  };
  assert.doesNotThrow(() => assertProductionBillingConfiguration(valid));
  assert.throws(() => assertProductionBillingConfiguration({ ...valid, QVPAY_APP_SECRET: "replace-with-secret" }), /production_qvapay_app_secret_missing_or_placeholder/);
  assert.throws(() => assertProductionBillingConfiguration({ ...valid, QVPAY_WEBHOOK_CALLBACK_URL: "http://api.axyronatomic.com/api/webhooks/qvapay" }), /production_qvapay_webhook_callback_must_be_https_origin/);
  assert.throws(() => assertProductionBillingConfiguration({ ...valid, CREDITS_PRICE_CENTS_PER_CREDIT: "0" }), /production_credit_price_invalid/);
  assert.doesNotThrow(() => assertProductionBillingConfiguration({ APP_ENV: "development" }));
});

test("production paid inference requires a complete provider/runtime chain", () => {
  const valid = {
    APP_ENV: "production",
    ALLOW_PAID_GPU_EXECUTION: "true",
    NANOGPT_API_KEY: "live-key",
    NANOGPT_MAX_COST_USD_PER_REQUEST: "0.25",
    INFERENCE_RUNTIME_URL: "http://axyroninference-agent.railway.internal:8090",
    AXYRON_RUNTIME_BEARER_TOKEN: "x".repeat(40),
    GPU_BRIDGE_WORKER_SESSION_ID: "worker-session",
  };
  assert.doesNotThrow(() => assertProductionInferenceConfiguration(valid));
  assert.throws(() => assertProductionInferenceConfiguration({ ...valid, NANOGPT_MAX_COST_USD_PER_REQUEST: "0" }), /production_nanogpt_request_cost_cap_invalid/);
  assert.throws(() => assertProductionInferenceConfiguration({ ...valid, NANOGPT_API_BASE: "http://api.nano-gpt.example/api/v1" }), /production_nanogpt_api_base_must_be_secure_origin/);
  assert.throws(() => assertProductionInferenceConfiguration({ ...valid, NANOGPT_API_BASE: "https://user:pass@api.nano-gpt.example/api/v1" }), /production_nanogpt_api_base_must_be_secure_origin/);
  assert.doesNotThrow(() => assertProductionInferenceConfiguration({ ...valid, NANOGPT_API_BASE: "https://api.nano-gpt.example/api/v1" }));
  assert.throws(() => assertProductionInferenceConfiguration({ ...valid, INFERENCE_RUNTIME_URL: "http://public.example.com/runtime" }), /production_inference_runtime_url_must_be_https_or_private_railway/);
  assert.throws(() => assertProductionInferenceConfiguration({ ...valid, AXYRON_RUNTIME_BEARER_TOKEN: "short" }), /production_inference_runtime_token_missing_or_weak/);
  assert.throws(() => assertProductionInferenceConfiguration({ ...valid, GPU_BRIDGE_WORKER_SESSION_ID: "" }), /production_gpu_bridge_worker_session_missing/);
  assert.doesNotThrow(() => assertProductionInferenceConfiguration({ APP_ENV: "production", ALLOW_PAID_GPU_EXECUTION: "false" }));
});
