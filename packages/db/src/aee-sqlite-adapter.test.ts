import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb } from "./client.ts";
import { migrateSchema } from "./migrator.ts";
import type { AeeUnitOfWork } from "@axyron/aee-contracts";
import { createSqliteAeeUnitOfWorkFactory } from "./aee/sqlite/unit-of-work.ts";

function setup() {
  const dbPath = path.join(os.tmpdir(), `axyron-aee-${randomUUID()}.sqlite`);
  const { sqlite } = createDb(dbPath);
  migrateSchema(sqlite);
  const factory = createSqliteAeeUnitOfWorkFactory(sqlite);
  return {
    dbPath,
    sqlite,
    factory,
    async close() {
      await factory.close();
      sqlite.close();
      try { fs.unlinkSync(dbPath); } catch {}
    },
  };
}

test("SQLite AEE unit of work commits repositories on one connection", async () => {
  const env = setup();
  try {
    const now = new Date();
    await env.factory.withTransaction(async (uow) => {
      const state = await uow.coreState.initializeIfAbsent({
        id: "core", mode: "guarded", status: "idle", version: "1",
        policyProfile: "default", lastDecisionAt: null, meta: { source: "test" },
        createdAt: now, updatedAt: now,
      });
      assert.equal(state.id, "core");
      await uow.events.append({
        id: "event-1", kind: "test.committed", severity: "info", actor: null,
        entityType: "test", entityId: "one", payload: { ok: true }, createdAt: now,
      });
      const listed = await uow.events.list({ entityType: "test" });
      assert.equal(listed.items.length, 1);
      assert.deepEqual(listed.items[0].payload, { ok: true });
      await uow.audit.append({
        id: "audit-1", actorUserId: null, action: "test.commit",
        targetType: "test", targetId: "one", meta: { ok: true }, createdAt: now,
      });
    });
    const committedAudit = env.sqlite.prepare("SELECT count(*) AS n FROM audit_log WHERE id = ?").get("audit-1") as { n: number };
    assert.equal(committedAudit.n, 1);

    await env.factory.withTransaction(async (uow) => {
      assert.equal((await uow.coreState.get("core"))?.version, "1");
      assert.equal((await uow.events.list()).items.length, 1);
    });
  } finally {
    await env.close();
  }
});

test("SQLite AEE unit of work rolls back every repository write on rejection", async () => {
  const env = setup();
  try {
    await assert.rejects(env.factory.withTransaction(async (uow) => {
      await uow.events.append({
        id: "event-rollback", kind: "test.rollback", severity: "warn", actor: null,
        entityType: null, entityId: null, payload: null, createdAt: new Date(),
      });
      await uow.audit.append({
        id: "audit-rollback", actorUserId: null, action: "test.rollback",
        targetType: null, targetId: null, meta: null, createdAt: new Date(),
      });
      throw new Error("abort transaction");
    }), /abort transaction/);

    await env.factory.withTransaction(async (uow) => {
      assert.equal((await uow.events.list()).items.length, 0);
    });
    const rolledBackAudit = env.sqlite.prepare("SELECT count(*) AS n FROM audit_log WHERE id = ?").get("audit-rollback") as { n: number };
    assert.equal(rolledBackAudit.n, 0);
  } finally {
    await env.close();
  }
});

test("SQLite AEE repositories cannot be used after their unit of work closes", async () => {
  const env = setup();
  try {
    let retained: AeeUnitOfWork | null = null;
    await env.factory.withTransaction(async (uow) => {
      retained = uow;
    });
    await assert.rejects(async () => retained!.events.list(), (error: unknown) => {
      assert.equal((error as { code?: string }).code, "transaction_failed");
      return true;
    });
  } finally {
    await env.close();
  }
});

test("SQLite AEE keyset pagination is stable for equal timestamps", async () => {
  const env = setup();
  try {
    const now = new Date("2026-01-01T00:00:00.000Z");
    await env.factory.withTransaction(async (uow) => {
      for (const id of ["a", "b", "c"]) {
        await uow.events.append({
          id, kind: "page.test", severity: "info", actor: null,
          entityType: null, entityId: null, payload: null, createdAt: now,
        });
      }
    });

    await env.factory.withTransaction(async (uow) => {
      const first = await uow.events.list({ limit: 2 });
      assert.deepEqual(first.items.map((item) => item.id), ["c", "b"]);
      assert.ok(first.nextCursor);
      const second = await uow.events.list({ limit: 2, cursor: first.nextCursor! });
      assert.deepEqual(second.items.map((item) => item.id), ["a"]);
      assert.equal(second.nextCursor, null);
    });
  } finally {
    await env.close();
  }
});

test("SQLite AEE memory version writes fail closed until the unique index exists", async () => {
  const env = setup();
  try {
    await assert.rejects(env.factory.withTransaction(async (uow) => {
      await uow.memory.createNextVersion({
        id: "memory-1", namespace: "test", kind: "note", key: "one",
        parentId: null, contentHash: "a".repeat(64), payload: { value: 1 },
        tags: [], source: "test", createdBy: null, createdAt: new Date(),
      });
    }), (error: unknown) => {
      assert.equal((error as { code?: string }).code, "unavailable");
      return true;
    });
  } finally {
    await env.close();
  }
});

test("SQLite AEE memory version allocation is serialized and checks expected versions", async () => {
  const env = setup();
  try {
    env.sqlite.exec(`CREATE UNIQUE INDEX aee_memory_version_unique
      ON aee_memory_items(namespace, kind, key, version)`);

    const secondSource = createDb(env.dbPath);
    const secondFactory = createSqliteAeeUnitOfWorkFactory(secondSource.sqlite);
    try {
      const write = (factory: typeof env.factory, id: string) => factory.withTransaction((uow) =>
        uow.memory.createNextVersion({
          id, namespace: "test", kind: "note", key: "shared",
          parentId: null, contentHash: id.padEnd(64, "0"), payload: { id },
          tags: [], source: "test", createdBy: null, createdAt: new Date(),
        }),
      );
      // Two independent adapter connections contend for the same SQLite file.
      const records = await Promise.all([
        write(env.factory, "memory-a"),
        write(secondFactory, "memory-b"),
      ]);
      assert.deepEqual(records.map((record) => record.version).sort(), [1, 2]);

      await assert.rejects(env.factory.withTransaction((uow) =>
        uow.memory.createNextVersion({
          id: "memory-stale", namespace: "test", kind: "note", key: "shared",
          parentId: null, contentHash: "b".repeat(64), payload: { stale: true },
          tags: [], source: "test", createdBy: null, createdAt: new Date(),
          expectedPreviousVersion: 0,
        }),
      ), (error: unknown) => {
        assert.equal((error as { code?: string }).code, "conflict");
        return true;
      });
    } finally {
      await secondFactory.close();
      secondSource.sqlite.close();
    }
  } finally {
    await env.close();
  }
});

test("SQLite AEE adapter persists append-only research and integer evaluations", async () => {
  const env = setup();
  try {
    const now = new Date();
    await env.factory.withTransaction(async (uow) => {
      await uow.research.append({
        id: "research-1", sourceType: "paper", title: "Test paper", uri: null,
        status: "captured", summary: null, payload: { source: "unit-test" },
        governance: null, createdBy: null, createdAt: now,
      });
      await uow.evaluations.append({
        id: "evaluation-1", subjectType: "model", subjectId: "model-1",
        suite: "smoke", status: "completed", score: 95, verdict: "pass",
        metrics: { accuracy: 0.95 }, evidence: null, createdBy: null, createdAt: now,
      });
      assert.equal((await uow.research.get("research-1"))?.title, "Test paper");
      assert.equal((await uow.evaluations.get("evaluation-1"))?.score, 95);
    });

    await assert.rejects(env.factory.withTransaction((uow) =>
      uow.evaluations.append({
        id: "evaluation-fractional", subjectType: "model", subjectId: "model-1",
        suite: "smoke", status: "completed", score: 95.5, verdict: "pass",
        metrics: null, evidence: null, createdBy: null, createdAt: now,
      }),
    ), (error: unknown) => {
      assert.equal((error as { code?: string }).code, "validation");
      return true;
    });
  } finally {
    await env.close();
  }
});


test("SQLite AEE factories resolve symlink aliases to one database identity", async () => {
  const env = setup();
  const aliasPath = `${env.dbPath}.alias`;
  let aliasSource: ReturnType<typeof createDb> | null = null;
  let aliasFactory: ReturnType<typeof createSqliteAeeUnitOfWorkFactory> | null = null;
  try {
    fs.symlinkSync(env.dbPath, aliasPath);
    aliasSource = createDb(aliasPath);
    aliasFactory = createSqliteAeeUnitOfWorkFactory(aliasSource.sqlite);

    await Promise.all([
      env.factory.withTransaction((uow) => uow.events.append({
        id: "alias-primary", kind: "alias.test", severity: "info", actor: null,
        entityType: null, entityId: null, payload: { via: "primary" }, createdAt: new Date(),
      })),
      aliasFactory.withTransaction((uow) => uow.events.append({
        id: "alias-secondary", kind: "alias.test", severity: "info", actor: null,
        entityType: null, entityId: null, payload: { via: "symlink" }, createdAt: new Date(),
      })),
    ]);

    const rows = env.sqlite.prepare(
      "SELECT id FROM aee_events WHERE id IN (?, ?) ORDER BY id",
    ).all("alias-primary", "alias-secondary") as Array<{ id: string }>;
    assert.deepEqual(rows.map((row) => row.id), ["alias-primary", "alias-secondary"]);
  } finally {
    if (aliasFactory) await aliasFactory.close();
    aliasSource?.sqlite.close();
    try { fs.unlinkSync(aliasPath); } catch {}
    await env.close();
  }
});

test("SQLite AEE close rejects new work and drains an active transaction", async () => {
  const env = setup();
  let releaseWork!: () => void;
  const workGate = new Promise<void>((resolve) => { releaseWork = resolve; });
  let signalStarted!: () => void;
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });

  try {
    const pending = env.factory.withTransaction(async (uow) => {
      await uow.events.append({
        id: "close-drain", kind: "close.test", severity: "info", actor: null,
        entityType: null, entityId: null, payload: null, createdAt: new Date(),
      });
      signalStarted();
      await workGate;
    });

    await started;
    const closing = env.factory.close();
    await assert.rejects(
      env.factory.withTransaction(async () => undefined),
      (error: unknown) => {
        assert.equal((error as { code?: string }).code, "unavailable");
        return true;
      },
    );

    releaseWork();
    await pending;
    await closing;
    const committed = env.sqlite.prepare("SELECT count(*) AS n FROM aee_events WHERE id = ?")
      .get("close-drain") as { n: number };
    assert.equal(committed.n, 1);
  } finally {
    releaseWork();
    await env.close();
  }
});


test("SQLite AEE retries external writer contention without blocking the event loop", async () => {
  const env = setup();
  let timerObserved = false;
  try {
    // Hold a writer lock through the caller-owned connection. The AEE adapter
    // must retry asynchronously rather than block Node's event loop.
    env.sqlite.exec("BEGIN IMMEDIATE");
    const releaseExternalLock = new Promise<void>((resolve) => {
      setTimeout(() => {
        timerObserved = true;
        env.sqlite.exec("ROLLBACK");
        resolve();
      }, 40);
    });

    await env.factory.withTransaction((uow) => uow.events.append({
      id: "external-lock-retry", kind: "lock.retry", severity: "info", actor: null,
      entityType: null, entityId: null, payload: null, createdAt: new Date(),
    }));
    await releaseExternalLock;

    assert.equal(timerObserved, true, "the event loop must run while the adapter waits for SQLite");
    const row = env.sqlite.prepare(
      "SELECT count(*) AS n FROM aee_events WHERE id = ?",
    ).get("external-lock-retry") as { n: number };
    assert.equal(row.n, 1);
  } finally {
    if (env.sqlite.inTransaction) env.sqlite.exec("ROLLBACK");
    await env.close();
  }
});


test("SQLite AEE factories serialize transactions across symlink aliases", async () => {
  const env = setup();
  const aliasPath = `${env.dbPath}.queue-alias`;
  let aliasSource: ReturnType<typeof createDb> | null = null;
  let aliasFactory: ReturnType<typeof createSqliteAeeUnitOfWorkFactory> | null = null;
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let signalFirstStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { signalFirstStarted = resolve; });
  let secondStarted = false;

  try {
    fs.symlinkSync(env.dbPath, aliasPath);
    aliasSource = createDb(aliasPath);
    aliasFactory = createSqliteAeeUnitOfWorkFactory(aliasSource.sqlite);

    const first = env.factory.withTransaction(async () => {
      signalFirstStarted();
      await firstGate;
    });
    await firstStarted;

    const second = aliasFactory.withTransaction(async () => {
      secondStarted = true;
    });

    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    assert.equal(secondStarted, false, "the second factory must wait for the first transaction");

    releaseFirst();
    await Promise.all([first, second]);
    assert.equal(secondStarted, true);
  } finally {
    releaseFirst();
    if (aliasFactory) await aliasFactory.close();
    aliasSource?.sqlite.close();
    try { fs.unlinkSync(aliasPath); } catch {}
    await env.close();
  }
});


test("SQLite AEE close drains a transaction queued behind another factory", async () => {
  const env = setup();
  const secondSource = createDb(env.dbPath);
  const secondFactory = createSqliteAeeUnitOfWorkFactory(secondSource.sqlite);
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
  let signalFirstStarted!: () => void;
  const firstStarted = new Promise<void>((resolve) => { signalFirstStarted = resolve; });
  let secondRan = false;

  try {
    const first = env.factory.withTransaction(async () => {
      signalFirstStarted();
      await firstGate;
    });
    await firstStarted;

    const second = secondFactory.withTransaction(async (uow) => {
      secondRan = true;
      await uow.events.append({
        id: "queued-close-drain", kind: "close.queue", severity: "info", actor: null,
        entityType: null, entityId: null, payload: null, createdAt: new Date(),
      });
    });
    const closing = secondFactory.close();

    releaseFirst();
    await Promise.all([first, second, closing]);
    assert.equal(secondRan, true);
    const row = env.sqlite.prepare(
      "SELECT count(*) AS n FROM aee_events WHERE id = ?",
    ).get("queued-close-drain") as { n: number };
    assert.equal(row.n, 1);
  } finally {
    releaseFirst();
    await secondFactory.close();
    secondSource.sqlite.close();
    await env.close();
  }
});
