import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProductionPersistence,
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
  ]) {
    assert.throws(() => assertProductionPersistenceConfiguration(env), /production_requires_managed_postgres/);
  }
});

test("production requires PostgreSQL URL and PostgreSQL runtime", () => {
  const env = { APP_ENV: "production", DATABASE_URL: "postgresql://db.example/app" };
  assert.doesNotThrow(() => assertProductionPersistenceConfiguration(env));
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
});

test("production rejects wildcard or invalid CORS origin", () => {
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "*" }), /production_cors_origin_must_not_be_wildcard/);
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "http://insecure.example" }), /production_cors_origin_must_use_https/);
  assert.throws(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "not-a-url" }), /production_cors_origin_invalid/);
  assert.doesNotThrow(() => assertProductionSecurityConfiguration({ APP_ENV: "production", CORS_ORIGIN: "https://axyronatomic.com" }));
  assert.doesNotThrow(() => assertProductionSecurityConfiguration({ APP_ENV: "production" }));
  assert.doesNotThrow(() => assertProductionSecurityConfiguration({ APP_ENV: "development", CORS_ORIGIN: "*" }));
});
