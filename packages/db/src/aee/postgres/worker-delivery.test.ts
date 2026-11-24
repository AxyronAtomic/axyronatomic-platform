import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { AeeWorkerDefinition } from "@axyron/aee-contracts";
import { createPostgresAeeOutbox } from "./outbox.ts";
import { createPostgresAeeWorkerReceipts } from "./worker-receipts.ts";
import { createPostgresAeeWorkerDeliveryCoordinator } from "./worker-delivery.ts";
import { createPostgresAeeWorkerQueue } from "./worker-queue.ts";
import { createIsolatedPgPool, loadCorePgMigrations, migratePostgresPool } from "../../migrate-postgres.ts";

const url = process.env.TEST_DATABASE_URL || process.env.AXYRON_TEST_DATABASE_URL || "";
const enabled = !!url && /^postgres(ql)?:\/\//i.test(url);
if (process.env.CI === "true" && !enabled) throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");

test("worker delivery rejects malformed leases and executable results before database access", async () => {
  let connected = false;
  let getterInvoked = false;
  let toJsonInvoked = false;
  const pool = {
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never;
  const delivery = createPostgresAeeWorkerDeliveryCoordinator(pool);
  const now = new Date("2034-01-01T00:00:00.000Z");
  const receipt = {
    eventId: "event-1", workerId: "worker-1", owner: "consumer-1",
    expiresAt: now, fencingToken: 1,
  };
  const outbox = { id: "event-1", owner: "consumer-1", expiresAt: now, fencingToken: 1 };

  const accessorResult = Object.defineProperty({}, "secret", {
    enumerable: true, get() { getterInvoked = true; return "unsafe"; },
  });
  await assert.rejects(
    delivery.completeAndAcknowledge(receipt, outbox, accessorResult),
    /invalid_worker_receipt_result/,
  );
  assert.equal(getterInvoked, false);

  const toJsonResult = {
    toJSON() { toJsonInvoked = true; return { accepted: true }; },
  };
  await assert.rejects(
    delivery.completeAndAcknowledge(receipt, outbox, toJsonResult),
    /invalid_worker_receipt_result/,
  );
  assert.equal(toJsonInvoked, false);

  await assert.rejects(
    delivery.completeAndAcknowledge(receipt, { ...outbox, fencingToken: 0 }),
    /invalid_outbox_lease/,
  );
  await assert.rejects(
    delivery.completeAndAcknowledge({ ...receipt, workerId: "" }, outbox),
    /invalid_worker_receipt_lease/,
  );
  await assert.rejects(
    delivery.acknowledgeCompletedAndAcknowledge(
      { eventId: "event-1", workerId: "worker-1" },
      { ...outbox, expiresAt: "not-a-date" as never },
    ),
    /invalid_outbox_lease/,
  );
  assert.equal(connected, false);
});

test("worker delivery commits receipt completion and outbox acknowledgement atomically",
  { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
    const pool = await createIsolatedPgPool(url);
    try {
      await migratePostgresPool(pool, loadCorePgMigrations());
      const queue = createPostgresAeeWorkerQueue(pool);
      const outbox = createPostgresAeeOutbox(pool);
      const receipts = createPostgresAeeWorkerReceipts(pool);
      const delivery = createPostgresAeeWorkerDeliveryCoordinator(pool);
      const workerId = `worker-delivery-${randomUUID()}`;
      const worker: AeeWorkerDefinition = {
        id: workerId, name: "Delivery coordinator test", team: "security",
        specialty: "atomic delivery", capabilities: ["aee:read", "aee:security_audit"],
        risk: "read_only", prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
      };
      const now = new Date("2034-01-01T00:00:00.000Z");
      await queue.registerWorker(worker, "registered", now);
      await queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);

      const eventId = randomUUID();
      const payload = { findingCount: 3 };
      await outbox.publish({ id: eventId, team: "security", topic: "scan.completed", payload, now });
      const [claimed] = await outbox.claim("delivery-test", now, 5_000, 1);
      assert.ok(claimed);
      const receipt = await receipts.claim({
        eventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "delivery-test", now, leaseMs: 5_000,
      });
      assert.equal(receipt.status, "claimed");
      if (receipt.status !== "claimed") throw new Error("expected_receipt_claim");

      await delivery.completeAndAcknowledge(receipt.lease, claimed.lease, { processed: true }, now);
      assert.equal((await outbox.list("delivered")).some(event => event.id === eventId), true);
      await assert.rejects(
        delivery.completeAndAcknowledge(receipt.lease, claimed.lease, {}, new Date(now.getTime() + 1)),
        /stale_or_invalid_outbox_lease/,
      );
      const duplicate = await receipts.claim({
        eventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "redelivery", now: new Date(now.getTime() + 1),
      });
      assert.deepEqual(duplicate, { status: "completed" });

      // Recovery case: the durable receipt is already completed, but the
      // outbox lease still needs its acknowledgement committed atomically.
      const replayEventId = randomUUID();
      await outbox.publish({ id: replayEventId, team: "security", topic: "scan.completed", payload, now });
      const [replayClaim] = await outbox.claim("delivery-replay", new Date(now.getTime() + 2), 5_000, 1);
      assert.ok(replayClaim);
      const replayReceipt = await receipts.claim({
        eventId: replayEventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "delivery-replay", now: new Date(now.getTime() + 2), leaseMs: 5_000,
      });
      assert.equal(replayReceipt.status, "claimed");
      if (replayReceipt.status !== "claimed") throw new Error("expected_replay_receipt_claim");
      await receipts.complete(replayReceipt.lease, { processed: true }, new Date(now.getTime() + 3));
      await delivery.acknowledgeCompletedAndAcknowledge(
        { eventId: replayEventId, workerId }, replayClaim.lease, new Date(now.getTime() + 4),
      );
      assert.equal((await outbox.list("delivered")).some(event => event.id === replayEventId), true);

      // Expired receipt leases must be reclaimed with a new fencing token.
      const expiryEventId = randomUUID();
      await outbox.publish({ id: expiryEventId, team: "security", topic: "scan.completed", payload, now });
      const [expiryOutbox] = await outbox.claim("delivery-expiry", new Date(now.getTime() + 20), 5_000, 1);
      assert.ok(expiryOutbox);
      const firstReceipt = await receipts.claim({
        eventId: expiryEventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "delivery-expiry", now: new Date(now.getTime() + 20), leaseMs: 10,
      });
      assert.equal(firstReceipt.status, "claimed");
      if (firstReceipt.status !== "claimed") throw new Error("expected_first_expiring_receipt");
      const reclaimedReceipt = await receipts.claim({
        eventId: expiryEventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "delivery-expiry-reclaimed", now: new Date(now.getTime() + 31), leaseMs: 5_000,
      });
      assert.equal(reclaimedReceipt.status, "claimed");
      if (reclaimedReceipt.status !== "claimed") throw new Error("expected_reclaimed_receipt");
      assert.ok(reclaimedReceipt.lease.fencingToken > firstReceipt.lease.fencingToken);
      await assert.rejects(
        delivery.completeAndAcknowledge(
          firstReceipt.lease, expiryOutbox.lease, {}, new Date(now.getTime() + 32),
        ),
        /stale_or_invalid_worker_receipt_lease/,
      );
      await delivery.completeAndAcknowledge(
        reclaimedReceipt.lease, expiryOutbox.lease, { reclaimed: true }, new Date(now.getTime() + 33),
      );

      const rollbackEventId = randomUUID();
      await outbox.publish({ id: rollbackEventId, team: "security", topic: "scan.completed", payload, now });
      const [rollbackClaim] = await outbox.claim("delivery-test", new Date(now.getTime() + 10), 5_000, 1);
      assert.ok(rollbackClaim);
      const rollbackReceipt = await receipts.claim({
        eventId: rollbackEventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "delivery-test", now: new Date(now.getTime() + 10), leaseMs: 5_000,
      });
      assert.equal(rollbackReceipt.status, "claimed");
      if (rollbackReceipt.status !== "claimed") throw new Error("expected_rollback_receipt_claim");

      await assert.rejects(
        delivery.completeAndAcknowledge(
          { ...rollbackReceipt.lease, fencingToken: rollbackReceipt.lease.fencingToken + 99 },
          rollbackClaim.lease, {}, new Date(now.getTime() + 11),
        ),
        /stale_or_invalid_worker_receipt_lease/,
      );
      await assert.rejects(
        delivery.completeAndAcknowledge(
          rollbackReceipt.lease,
          { ...rollbackClaim.lease, fencingToken: rollbackClaim.lease.fencingToken + 99 },
          {}, new Date(now.getTime() + 11),
        ),
        /stale_or_invalid_outbox_lease/,
      );
      const stillProcessing = await receipts.claim({
        eventId: rollbackEventId, workerId, team: "security", topic: "scan.completed",
        payload, owner: "other", now: new Date(now.getTime() + 12), leaseMs: 5_000,
      });
      assert.deepEqual(stillProcessing, {
        status: "busy",
        expiresAt: new Date(now.getTime() + 5_000),
      });
      await outbox.retry(rollbackClaim.lease, "test_cleanup", new Date(now.getTime() + 13), 0);
      await receipts.release(rollbackReceipt.lease, new Date(now.getTime() + 13));
    } finally {
      await pool.end();
    }
  });
