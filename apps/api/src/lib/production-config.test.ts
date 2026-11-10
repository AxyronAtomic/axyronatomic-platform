import test from "node:test";
import assert from "node:assert/strict";
import { assertProductionPersistence } from "./production-config.ts";

test("local development retains SQLite compatibility", () => {
  assert.doesNotThrow(() => assertProductionPersistence({ APP_ENV: "development" }, { mode: "sqlite" }));
});

test("production rejects SQLite even when explicitly selected", () => {
  assert.throws(
    () => assertProductionPersistence({ APP_ENV: "production", DB_DRIVER: "sqlite", DATABASE_URL: "file:./data/app.sqlite" }, { mode: "sqlite" }),
    /production_requires_managed_postgres/,
  );
});

test("production requires a PostgreSQL URL and runtime", () => {
  assert.throws(
    () => assertProductionPersistence({ APP_ENV: "production", DATABASE_URL: "file:./data/app.sqlite" }, { mode: "sqlite" }),
    /production_requires_managed_postgres/,
  );
  assert.doesNotThrow(() =>
    assertProductionPersistence({ APP_ENV: "production", DATABASE_URL: "postgresql://db.example/app" }, { mode: "postgres" }),
  );
});
