import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  createIsolatedPgPool,
  loadCorePgMigrations,
  migratePostgresPool,
} from "../../migrate-postgres.ts";
import { createPostgresAeeUnitOfWorkFactory } from "./unit-of-work.ts";
import type { CoreStateRecord, MemoryRecord, EngineRunRecord } from "@axyron/aee-contracts";

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = databaseUrl ? false : "TEST_DATABASE_URL is not set";

test("PostgreSQL AEE persistence integration", { skip }, async (t) => {
  const pool = await createIsolatedPgPool(databaseUrl!);
  const factory = createPostgresAeeUnitOfWorkFactory(pool);
  await migratePostgresPool(pool, loadCorePgMigrations());

  const coreId = `core-${randomUUID()}`;
  const namespace = `test-${randomUUID()}`;

  await t.test("initializes and guards core state updates", async () => {
    const now = new Date();
    const record: CoreStateRecord = {
      id: coreId,
      mode: "guarded",
      status: "idle",
      version: "1",
      policyProfile: "test-profile",
      lastDecisionAt: null,
      meta: { nested: { ok: true } },
      createdAt: now,
      updatedAt: now,
    };
    const initialized = await factory.withTransaction(async (uow) => {
      const first = await uow.coreState.initializeIfAbsent(record);
      const second = await uow.coreState.initializeIfAbsent(record);
      assert.deepEqual(first, second, "initializeIfAbsent must be idempotent");
      return first;
    });
    assert.equal(initialized.mode, "guarded");
    assert.deepEqual(initialized.meta, { nested: { ok: true } });

    const updated = await factory.withTransaction(async (uow) => uow.coreState.updateGuarded({
      id: coreId,
      expectedUpdatedAt: initialized.updatedAt,
      patch: {
        mode: "advisory",
        status: "idle",
        policyProfile: "next-profile",
        lastDecisionAt: new Date(),
        meta: { changed: true },
        updatedAt: new Date(initialized.updatedAt.getTime() + 1000),
      },
    }));
    assert.equal(updated.mode, "advisory");
    assert.deepEqual(updated.meta, { changed: true });

    await assert.rejects(
      factory.withTransaction(async (uow) => uow.coreState.updateGuarded({
        id: coreId,
        expectedUpdatedAt: initialized.updatedAt,
        patch: { mode: "disabled", status: "idle", policyProfile: "stale", lastDecisionAt: null, meta: null, updatedAt: new Date() },
      })),
      (error: { code?: string }) => error.code === "conflict",
    );
  });

  await t.test("rolls back every write when the callback rejects", async () => {
    const runId = randomUUID();
    const eventId = randomUUID();
    await assert.rejects(factory.withTransaction(async (uow) => {
      await uow.runs.append({
        id: runId,
        engine: "memory",
        action: "rollback_probe",
        status: "completed_local",
        requestedBy: null,
        input: { probe: true },
        output: null,
        error: null,
        policyResult: "allow",
        linkedGpuBridgeJobId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      await uow.events.append({
        id: eventId,
        kind: "rollback_probe",
        severity: "info",
        actor: null,
        entityType: "engine_run",
        entityId: runId,
        payload: { probe: true },
        createdAt: new Date(),
      });
      throw new Error("force rollback");
    }), /force rollback/);

    const found = await factory.withTransaction(async (uow) => ({
      run: await uow.runs.get(runId),
      events: await uow.events.list({ entityId: runId }),
    }));
    assert.equal(found.run, null);
    assert.equal(found.events.items.length, 0);
  });

  await t.test("serializes memory version creation and enforces optimistic version checks", async () => {
    const base = {
      namespace,
      kind: "decision",
      key: "current",
      parentId: null,
      contentHash: "hash",
      payload: { value: 1 },
      tags: ["a", "b"],
      source: "test",
      createdBy: null,
    };
    const versions = await Promise.all(Array.from({ length: 8 }, (_, index) =>
      factory.withTransaction(async (uow) => uow.memory.createNextVersion({
        ...base,
        id: randomUUID(),
        contentHash: `hash-${index}`,
        createdAt: new Date(Date.now() + index),
      }))));
    assert.deepEqual(versions.map((entry) => entry.version).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);

    await assert.rejects(
      factory.withTransaction(async (uow) => uow.memory.createNextVersion({
        ...base,
        id: randomUUID(),
        expectedPreviousVersion: 1,
        createdAt: new Date(),
      })),
      (error: { code?: string }) => error.code === "conflict",
    );

    const current = await factory.withTransaction(async (uow) => uow.memory.getCurrent({ namespace, kind: "decision", key: "current" }));
    assert.equal(current?.version, 8);
    assert.deepEqual(current?.tags, ["a", "b"]);
    assert.deepEqual(current?.payload, { value: 1 });

    const old = await factory.withTransaction(async (uow) => uow.memory.getVersion({ namespace, kind: "decision", key: "current", version: 1 }));
    assert.equal(old?.contentHash, "hash-0");
  });

  await t.test("paginates runs with a stable keyset cursor and applies filters", async () => {
    const engine = `paging-${randomUUID()}`;
    const baseTime = Date.now() - 10_000;
    for (let index = 0; index < 5; index += 1) {
      const record: EngineRunRecord = {
        id: randomUUID(),
        engine,
        action: `action_${index}`,
        status: "completed_local",
        requestedBy: null,
        input: { index },
        output: null,
        error: null,
        policyResult: "allow",
        linkedGpuBridgeJobId: null,
        createdAt: new Date(baseTime + index * 1000),
        updatedAt: new Date(baseTime + index * 1000),
      };
      await factory.withTransaction(async (uow) => uow.runs.append(record));
    }

    const first = await factory.withTransaction(async (uow) => uow.runs.list({ engine, limit: 2 }));
    assert.equal(first.items.length, 2);
    assert.ok(first.nextCursor);
    const second = await factory.withTransaction(async (uow) => uow.runs.list({ engine, limit: 2, cursor: first.nextCursor! }));
    const third = await factory.withTransaction(async (uow) => uow.runs.list({ engine, limit: 2, cursor: second.nextCursor! }));
    assert.equal(third.items.length, 1);
    assert.equal(third.nextCursor, null);
    const ids = [...first.items, ...second.items, ...third.items].map((entry) => entry.id);
    assert.equal(new Set(ids).size, 5);
  });

  await t.test("rejects invalid memory list limits without leaking SQL", async () => {
    await assert.rejects(
      factory.withTransaction(async (uow) => uow.memory.list({ limit: 0 })),
      (error: { code?: string }) => error.code === "validation",
    );
  });

  await factory.close();
  await pool.end();
});
