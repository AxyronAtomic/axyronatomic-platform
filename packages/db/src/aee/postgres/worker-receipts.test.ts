import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AeeWorkerDefinition } from "@axyron/aee-contracts";
import { createPostgresAeeOutbox } from "./outbox.ts";
import { createPostgresAeeWorkerReceipts } from "./worker-receipts.ts";
import { createPostgresAeeWorkerQueue } from "./worker-queue.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

const worker: AeeWorkerDefinition = {
  id: "worker-receipt-test", name: "Receipt test", team: "security",
  specialty: "idempotency", capabilities: ["aee:read", "aee:security_audit"],
  risk: "read_only", prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
};
const now = new Date("2032-01-01T00:00:00.000Z");

test("worker receipt claim rejects malformed request containers and payload types before database access", async () => {
  let connected = false;
  const receipts = createPostgresAeeWorkerReceipts({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  await assert.rejects(receipts.claim(null as never), /invalid_worker_receipt_claim/);
  await assert.rejects(receipts.claim({
    eventId: "event-1", workerId: "worker-1", team: "security",
    topic: "task.completed", payload: [], owner: "consumer-1", now,
  } as never), /invalid_worker_receipt_claim/);
  await assert.rejects(receipts.reapExpired("not-a-date" as never), /invalid_worker_receipt_time/);
  assert.equal(connected, false);
});


test("worker receipt payload canonicalization rejects accessors and unsafe JSON before database access", async () => {
  let getterInvoked = false;
  let connected = false;
  const receipts = createPostgresAeeWorkerReceipts({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const accessorPayload = { value: "safe" };
  Object.defineProperty(accessorPayload, "value", {
    enumerable: true, get() { getterInvoked = true; return "unsafe"; },
  });
  await assert.rejects(receipts.claim({
    eventId: "event-1", workerId: "worker-1", team: "security",
    topic: "task.completed", payload: accessorPayload, owner: "consumer-1", now,
  }), /invalid_worker_receipt_payload/);
  assert.equal(getterInvoked, false);
  assert.equal(connected, false);

  const sparse = new Array(2);
  await assert.rejects(receipts.claim({
    eventId: "event-1", workerId: "worker-1", team: "security",
    topic: "task.completed", payload: { sparse }, owner: "consumer-1", now,
  }), /invalid_worker_receipt_payload/);
  assert.equal(connected, false);

  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  await assert.rejects(receipts.claim({
    eventId: "event-1", workerId: "worker-1", team: "security",
    topic: "task.completed", payload: cyclic, owner: "consumer-1", now,
  }), /invalid_worker_receipt_payload/);
  assert.equal(connected, false);
});

test("worker receipt completion rejects executable result properties before database access", async () => {
  let getterInvoked = false;
  let connected = false;
  const receipts = createPostgresAeeWorkerReceipts({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const lease = {
    eventId: "event-1", workerId: "worker-1", owner: "consumer-1",
    expiresAt: now, fencingToken: 1,
  };
  const accessorResult = Object.defineProperty({}, "value", {
    enumerable: true, get() { getterInvoked = true; return "unsafe"; },
  });
  await assert.rejects(receipts.complete(lease, accessorResult), /invalid_worker_receipt_result/);
  assert.equal(getterInvoked, false);
  assert.equal(connected, false);

  let toJsonInvoked = false;
  const toJsonResult = {
    toJSON() { toJsonInvoked = true; return { accepted: true }; },
  };
  await assert.rejects(receipts.complete(lease, toJsonResult), /invalid_worker_receipt_result/);
  assert.equal(toJsonInvoked, false);
  assert.equal(connected, false);
});

test("worker receipt complete and release reject malformed leases before database access", async () => {
  let connected = false;
  const receipts = createPostgresAeeWorkerReceipts({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  await assert.rejects(receipts.complete(null as never), /invalid_worker_receipt_lease/);
  await assert.rejects(receipts.release({
    eventId: "event-1", workerId: "worker-1", owner: "x".repeat(201),
    expiresAt: now, fencingToken: 1,
  }), /invalid_worker_receipt_lease/);
  assert.equal(connected, false);
});

test("worker receipt recovery removes expired processing leases", async () => {
  const statements: unknown[] = [];
  const pool = {
    async query(sql: string, values?: unknown[]) {
      statements.push(sql, values);
      return { rows: [], rowCount: sql.startsWith("DELETE FROM aee_worker_event_receipts") ? 2 : 0 };
    },
  };
  const receipts = createPostgresAeeWorkerReceipts(pool as never);
  const recovered = await receipts.reapExpired(new Date(1_000));
  assert.equal(recovered, 2);
  assert.equal(statements.at(0), "DELETE FROM aee_worker_event_receipts WHERE status='processing' AND lease_expires_at_ms<=$1");
  assert.deepEqual(statements.at(1), [1_000]);
});

test("worker receipt completion rejects an outbox lease reclaimed before completion", {
  skip: !enabled && "isolated PostgreSQL is not configured",
}, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const outbox = createPostgresAeeOutbox(pool);
    const receipts = createPostgresAeeWorkerReceipts(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    const eventId = randomUUID();
    const payload = { taskId: "reclaimed-before-complete" };
    await outbox.publish({ id: eventId, team: "security", topic: "task.completed", payload, now });
    const [outboxClaim] = await outbox.claim("dispatcher-reaper", now, 1_000);
    assert.ok(outboxClaim);
    const receiptClaim = await receipts.claim({
      eventId, workerId: worker.id, team: "security", topic: "task.completed",
      payload, owner: "dispatcher-reaper", now, leaseMs: 5_000,
    });
    assert.equal(receiptClaim.status, "claimed");
    if (receiptClaim.status !== "claimed") throw new Error("expected_receipt_claim");

    // Deliberately reclaim the outbox without first releasing the receipt.
    // complete() must fail closed rather than marking a receipt for a requeued event.
    assert.equal(await outbox.reapExpired(new Date(now.getTime() + 1_001)), 1);
    await assert.rejects(
      receipts.complete(receiptClaim.lease, { accepted: true }, new Date(now.getTime() + 1_002)),
      /stale_or_invalid_outbox_lease/,
    );
    assert.equal((await outbox.list("pending")).some(event => event.id === eventId), true);
    assert.equal((await receipts.reapExpired(new Date(now.getTime() + 5_001))), 1);
  } finally {
    await pool.end();
  }
});

test("worker receipt claim requires the matching active outbox lease", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("SELECT o.team")) return { rows: [{
        event_team: "security", event_topic: "task.completed",
        payload_json: { taskId: "task-1" }, event_status: "delivered",
        event_lease_owner: null, event_lease_expires_at_ms: null,
        worker_team: "security", worker_status: "enabled",
      }], rowCount: 1 };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const receipts = createPostgresAeeWorkerReceipts({ async connect() { return client; } } as never);
  await assert.rejects(receipts.claim({
    eventId: "event-1", workerId: worker.id, team: "security",
    topic: "task.completed", payload: { taskId: "task-1" }, owner: "consumer-1", now,
  }), /worker_receipt_outbox_not_active/);
  assert.equal(statements.some((sql) => sql.startsWith("UPDATE aee_worker_receipt_sequence")), false);
  assert.equal(statements.at(-1), "ROLLBACK");
});

test("worker receipt claim fails closed when its fencing sequence is exhausted or missing", async () => {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("SELECT o.team")) return { rows: [{
        event_team: "security", event_topic: "task.completed",
        payload_json: { taskId: "task-1" }, event_status: "leased",
        event_lease_owner: "consumer-1", event_lease_expires_at_ms: now.getTime() + 1_000,
        worker_team: "security", worker_status: "enabled",
      }], rowCount: 1 };
      if (sql.startsWith("SELECT * FROM aee_worker_event_receipts")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("UPDATE aee_worker_receipt_sequence")) return { rows: [], rowCount: 0 };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  };
  const receipts = createPostgresAeeWorkerReceipts({ async connect() { return client; } } as never);
  await assert.rejects(receipts.claim({
    eventId: "event-1", workerId: worker.id, team: "security",
    topic: "task.completed", payload: { taskId: "task-1" }, owner: "consumer-1", now,
  }), /worker_receipt_fencing_sequence_exhausted_or_missing/);
  assert.equal(statements.some((sql) => sql.startsWith("INSERT INTO aee_worker_event_receipts")), false);
  assert.equal(statements.at(-1), "ROLLBACK");
});

test("worker receipt claim rejects malformed identities and out-of-range leases before database access", async () => {
  let connected = false;
  const receipts = createPostgresAeeWorkerReceipts({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const base = {
    eventId: "event-1", workerId: "worker-1", team: "security",
    topic: "task.completed", payload: { ok: true }, owner: "consumer-1", now,
  };
  for (const input of [
    { ...base, eventId: null as never },
    { ...base, workerId: 7 as never },
    { ...base, owner: "x".repeat(201) },
  ]) {
    await assert.rejects(receipts.claim(input), /invalid_worker_receipt_claim/);
  }
  await assert.rejects(
    receipts.claim({ ...base, now: new Date(8_640_000_000_000_000), leaseMs: 1_000 }),
    /invalid_worker_receipt_claim/,
  );
  await assert.rejects(
    receipts.claim({ ...base, leaseMs: 86_400_001 }),
    /invalid_worker_receipt_claim/,
  );
  assert.equal(connected, false);
});

test("worker receipt team compatibility migration is loaded exactly once", () => {
  const ids = loadCorePgMigrations().map(x => x.id);
  assert.equal(ids.filter(x => x === "0018_aee_worker_receipt_team_compatibility").length, 1);
  const migration = loadCorePgMigrations().find(x => x.id === "0018_aee_worker_receipt_team_compatibility");
  assert.ok(migration?.sql.includes("'cybersecurity'"));
  assert.ok(migration?.sql.includes("'core_governance'"));
});

test("worker receipt migration is loaded exactly once", () => {
  const ids = loadCorePgMigrations().map(x => x.id);
  assert.equal(ids.filter(x => x === "0017_aee_worker_event_receipts").length, 1);
});

test("worker receipts fence claims, reject conflicts and suppress completed redelivery",
  { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
    const pool = await createIsolatedPgPool(url);
    try {
      await migratePostgresPool(pool, loadCorePgMigrations());
      const queue = createPostgresAeeWorkerQueue(pool);
      const outbox = createPostgresAeeOutbox(pool);
      const receipts = createPostgresAeeWorkerReceipts(pool);
      await queue.registerWorker(worker, "registered", now);
      await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
      const eventId = randomUUID();
      const payload = { taskId: "task-1", value: 42 };
      await outbox.publish({ id: eventId, team: "security", topic: "task.completed", payload, now });
      const [outboxClaim] = await outbox.claim("consumer-a", now, 30_000);
      assert.ok(outboxClaim);

      await assert.rejects(receipts.claim({ eventId, workerId: worker.id, team: "security",
        topic: "forged.topic", payload, owner: "consumer-x", now }), /event_mismatch/);
      const first = await receipts.claim({ eventId, workerId: worker.id, team: "security",
        topic: "task.completed", payload, owner: "consumer-a", now, leaseMs: 1_000 });
      assert.equal(first.status, "claimed");
      if (first.status !== "claimed") throw new Error("expected_receipt_claim");
      const busy = await receipts.claim({ eventId, workerId: worker.id, team: "security",
        topic: "task.completed", payload, owner: "consumer-b", now: new Date(now.getTime() + 100), leaseMs: 1_000 });
      assert.equal(busy.status, "busy");
      await assert.rejects(receipts.claim({ eventId, workerId: worker.id, team: "security",
        topic: "task.completed", payload: { taskId: "tampered" }, owner: "consumer-b", now }), /payload_conflict|event_mismatch/);

      assert.equal(await receipts.reapExpired(new Date(now.getTime() + 1_001)), 1);
      const reclaimed = await receipts.claim({ eventId, workerId: worker.id, team: "security",
        topic: "task.completed", payload, owner: "consumer-a", now: new Date(now.getTime() + 1_001), leaseMs: 1_000 });
      assert.equal(reclaimed.status, "claimed");
      if (reclaimed.status !== "claimed") throw new Error("expected_reclaimed_receipt");
      assert.ok(reclaimed.lease.fencingToken > first.lease.fencingToken);
      await assert.rejects(receipts.complete(first.lease, {}, new Date(now.getTime() + 1_002)), /stale_or_invalid/);
      await receipts.complete(reclaimed.lease, { accepted: true }, new Date(now.getTime() + 1_002));
      const duplicate = await receipts.claim({ eventId, workerId: worker.id, team: "security",
        topic: "task.completed", payload, owner: "consumer-c", now: new Date(now.getTime() + 1_003) });
      assert.deepEqual(duplicate, { status: "completed" });
    } finally {
      await pool.end();
    }
  });

test("completeAndAcknowledge rejects an outbox lease reclaimed before finalization", {
  skip: !enabled && "isolated PostgreSQL is not configured",
}, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const outbox = createPostgresAeeOutbox(pool);
    const receipts = createPostgresAeeWorkerReceipts(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    const eventId = randomUUID();
    const payload = { taskId: "reclaim-before-finalize" };
    await outbox.publish({ id: eventId, team: "security", topic: "task.completed", payload, now });
    const [outboxClaim] = await outbox.claim("dispatcher-finalize-old", now, 100);
    assert.ok(outboxClaim);
    const receiptClaim = await receipts.claim({
      eventId, workerId: worker.id, team: "security", topic: "task.completed",
      payload, owner: "dispatcher-finalize-old", now, leaseMs: 5_000,
    });
    assert.equal(receiptClaim.status, "claimed");
    if (receiptClaim.status !== "claimed") throw new Error("expected_receipt_claim");

    const reclaimedAt = new Date(now.getTime() + 101);
    assert.equal(await outbox.reapExpired(reclaimedAt), 1);
    await assert.rejects(
      receipts.completeAndAcknowledge(
        receiptClaim.lease,
        outboxClaim.lease,
        { accepted: true },
        new Date(reclaimedAt.getTime() + 1),
      ),
      /stale_or_invalid_outbox_lease/,
    );

    assert.equal((await outbox.list("pending")).some(event => event.id === eventId), true);
    const secondReceipt = await receipts.claim({
      eventId, workerId: worker.id, team: "security", topic: "task.completed",
      payload, owner: "consumer-finalize-new", now: new Date(reclaimedAt.getTime() + 2),
    });
    assert.equal(secondReceipt.status, "busy");
    assert.equal(await receipts.reapExpired(new Date(now.getTime() + 5_001)), 1);
  } finally {
    await pool.end();
  }
});

test("worker receipt completion and outbox acknowledgement commit atomically", {
  skip: !enabled && "isolated PostgreSQL is not configured",
}, async () => {
  const pool = await createIsolatedPgPool(url);
  try {
    await migratePostgresPool(pool, loadCorePgMigrations());
    const queue = createPostgresAeeWorkerQueue(pool);
    const outbox = createPostgresAeeOutbox(pool);
    const receipts = createPostgresAeeWorkerReceipts(pool);
    await queue.registerWorker(worker, "registered", now);
    await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    const eventId = randomUUID();
    const payload = { taskId: "atomic-finalize", accepted: true };
    await outbox.publish({ id: eventId, team: "security", topic: "task.completed", payload, now });
    const [outboxClaim] = await outbox.claim("dispatcher-atomic", now, 5_000);
    assert.ok(outboxClaim);
    const receiptClaim = await receipts.claim({
      eventId, workerId: worker.id, team: "security", topic: "task.completed",
      payload, owner: "dispatcher-atomic", now, leaseMs: 5_000,
    });
    assert.equal(receiptClaim.status, "claimed");
    if (receiptClaim.status !== "claimed") throw new Error("expected_atomic_receipt_claim");

    await assert.rejects(
      receipts.completeAndAcknowledge(
        receiptClaim.lease,
        { ...outboxClaim.lease, fencingToken: outboxClaim.lease.fencingToken + 1 },
        { accepted: true },
        new Date(now.getTime() + 1),
      ),
      /stale_or_invalid_outbox_lease/,
    );
    assert.equal((await receipts.claim({
      eventId, workerId: worker.id, team: "security", topic: "task.completed",
      payload, owner: "consumer-retry", now: new Date(now.getTime() + 2),
    })).status, "busy");
    assert.equal((await outbox.list("leased")).some(event => event.id === eventId), true);

    await receipts.completeAndAcknowledge(
      receiptClaim.lease, outboxClaim.lease, { accepted: true }, new Date(now.getTime() + 3),
    );
    assert.equal((await outbox.list("delivered")).some(event => event.id === eventId), true);
    assert.deepEqual(await receipts.claim({
      eventId, workerId: worker.id, team: "security", topic: "task.completed",
      payload, owner: "consumer-duplicate", now: new Date(now.getTime() + 4),
    }), { status: "completed" });
  } finally {
    await pool.end();
  }
});


test("worker receipt renews only the current live fenced lease", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
 const pool=await createIsolatedPgPool(url); try {
  await migratePostgresPool(pool,loadCorePgMigrations()); const queue=createPostgresAeeWorkerQueue(pool);
  const outbox=createPostgresAeeOutbox(pool); const receipts=createPostgresAeeWorkerReceipts(pool);
  await queue.registerWorker(worker,"registered",now); await queue.transitionWorkerStatus(worker.id,"registered","enabled",now);
  const eventId=randomUUID(); const payload={taskId:"renew-receipt"}; await outbox.publish({id:eventId,team:"security",topic:"task.completed",payload,now});
  const [outboxClaim]=await outbox.claim("renew-worker",now,5_000); assert.ok(outboxClaim);
  const claim=await receipts.claim({eventId,workerId:worker.id,team:"security",topic:"task.completed",payload,owner:"renew-worker",now,leaseMs:1000});
  assert.equal(claim.status,"claimed"); if(claim.status!=="claimed") throw new Error("expected_receipt_claim");
  const renewed=await receipts.renewLease(claim.lease,new Date(now.getTime()+100),2000);
  assert.equal(renewed.fencingToken,claim.lease.fencingToken);
  assert.equal(renewed.expiresAt.getTime(),now.getTime()+2100);
  await assert.rejects(receipts.renewLease({...claim.lease,fencingToken:claim.lease.fencingToken+1},new Date(now.getTime()+101),2000),/stale_or_invalid_worker_receipt_lease/);
   await assert.rejects(
     receipts.renewLease(claim.lease,new Date(8_640_000_000_000_000),1_000),
     /invalid_worker_receipt_renewal/,
   );
  await receipts.release(renewed,new Date(now.getTime()+200));
 } finally { await pool.end(); }
});
