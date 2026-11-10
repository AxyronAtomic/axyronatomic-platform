import test from "node:test";
import assert from "node:assert/strict";
import {
  assertProductionPersistence,
  assertProductionPersistenceConfiguration,
  assertProductionPersistenceRuntime,
} from "./production-config.ts";

test("development and tests retain SQLite compatibility", () => {
  assert.doesNotThrow(() => assertProductionPersistenceConfiguration({ APP_ENV: "development" }));
  assert.doesNotThrow(() => assertProductionPersistence({ APP_ENV: "test" }, { mode: "sqlite" }));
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
