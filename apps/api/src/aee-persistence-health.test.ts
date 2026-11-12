import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import {
  createDb,
  migrateSchema,
  createSqliteAeeUnitOfWorkFactory,
  type SqliteAeeUnitOfWorkFactory,
} from "@axyron/db";
import { checkAeePersistence } from "./routes/aee-contracts.ts";

const databasePath = `/tmp/axyron-aee-health-${randomUUID()}.sqlite`;
const { sqlite } = createDb(databasePath);
migrateSchema(sqlite);
let factory: SqliteAeeUnitOfWorkFactory | null = createSqliteAeeUnitOfWorkFactory(sqlite);

test("persistence health performs a real SQLite read", async () => {
  assert.ok(factory);
  const result = await checkAeePersistence(factory, "sqlite");
  assert.equal(result.ok, true);
  assert.equal(result.available, true);
  assert.equal(result.status, "healthy");
  assert.equal(result.reason, "sqlite_persistence_query_succeeded");
});

test("persistence health fails closed after the runtime is closed", async () => {
  assert.ok(factory);
  await factory.close();
  const closed = factory;
  factory = null;
  const result = await checkAeePersistence(closed, "sqlite");
  assert.equal(result.ok, false);
  assert.equal(result.available, false);
  assert.equal(result.status, "unavailable");
  assert.equal(result.reason, "persistence_health_check_failed");
});

test("persistence health does not leak internal failure details", async () => {
  const unavailable = {
    withTransaction: async () => {
      throw new Error("postgres://user:secret@internal-host/prod password=hunter2");
    },
  };
  const result = await checkAeePersistence(unavailable as any, "postgres");
  const serialized = JSON.stringify(result);
  assert.equal(result.ok, false);
  assert.equal(result.status, "unavailable");
  assert.equal(serialized.includes("hunter2"), false);
  assert.equal(serialized.includes("internal-host"), false);
  assert.equal(serialized.includes("postgres://"), false);
});

after(() => {
  try { sqlite.close(); } catch {}
  try { fs.unlinkSync(databasePath); } catch {}
});
