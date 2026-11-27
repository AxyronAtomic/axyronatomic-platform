import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { migrateSchema } from "../../migrator.ts";
import { createSqliteAeeWorkerQueue } from "./worker-queue.ts";
import type { AeeWorkerDefinition, AeeWorkerTask } from "@axyron/aee-contracts";

const worker: AeeWorkerDefinition = {
  id: "worker-test-security", name: "Security test worker", team: "security",
  specialty: "test", capabilities: ["aee:read", "aee:security_audit"],
  risk: "read_only",
  prohibited: ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"],
};
const now = new Date("2030-01-01T00:00:00.000Z");
function task(id: string): AeeWorkerTask {
  return {
    id, type: "security_scan", requiredCapabilities: ["aee:security_audit"],
    risk: "read_only", payload: { target: "fixture" }, createdAt: now,
    deadlineAt: new Date(now.getTime() + 60_000),
  };
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-worker-queue-"));
  const filename = path.join(dir, "aee.sqlite");
  const db = new Database(filename);
  migrateSchema(db);
  const queue = createSqliteAeeWorkerQueue(db);
  queue.registerWorker(worker, "registered", now);
  queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
  return {
    db, queue, filename,
    close() { db.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
}

test("SQLite lease mutations reject malformed task identifiers without changing tasks", () => {
  const f = fixture();
  try {
    assert.throws(() => f.queue.complete(null as never, {} as never, {}, now), /stale_or_invalid_worker_lease/);
    assert.equal(f.queue.listTasks().length, 0);
  } finally { f.close(); }
});

test("SQLite setWorkerStatus rejects malformed requests without querying or changing state", () => {
  const f = fixture();
  try {
    assert.throws(() => f.queue.setWorkerStatus(null as never, "enabled"), /invalid_worker_status_request/);
    assert.throws(() => f.queue.setWorkerStatus(worker.id, "unknown" as never), /invalid_worker_status_request/);
    assert.equal(f.queue.getWorker(worker.id)?.status, "enabled");
  } finally { f.close(); }
});

test("SQLite worker transition rejects malformed identifiers and states without changing worker status", () => {
  const f = fixture();
  try {
    assert.throws(() => f.queue.transitionWorkerStatus(null as never, "registered", "enabled", now), /invalid_worker_status_transition/);
    assert.throws(() => f.queue.transitionWorkerStatus(worker.id, "unknown" as never, "enabled", now), /invalid_worker_status_transition/);
    assert.throws(() => f.queue.transitionWorkerStatus(worker.id, "enabled", "unknown" as never, now), /invalid_worker_status_transition/);
    assert.equal(f.queue.getWorker(worker.id)?.status, "enabled");
  } finally { f.close(); }
});

test("SQLite enqueue rejects malformed task identifiers without inserting rows", () => {
  const f = fixture();
  try {
    assert.throws(() => f.queue.enqueue(null as never), /invalid_task/);
    assert.throws(() => f.queue.enqueue({ ...task("x"), id: null } as never), /invalid_task/);
    assert.throws(() => f.queue.enqueue({ ...task("x"), type: 7 } as never), /invalid_task/);
    assert.equal(f.queue.listTasks().length, 0);
  } finally { f.close(); }
});

test("durable queue persists tasks and worker state across database reopen", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("persisted-task"));
    f.db.close();
    const reopened = new Database(f.filename);
    try {
      const queue = createSqliteAeeWorkerQueue(reopened);
      assert.equal(queue.getTask("persisted-task")?.status, "queued");
      assert.equal((reopened.prepare("SELECT status FROM aee_workers WHERE id=?").get(worker.id) as {status:string}).status, "enabled");
    } finally { reopened.close(); }
  } finally { try { f.close(); } catch { /* already closed */ } }
});

test("SQLite queue rejects invalid worker IDs before querying for claims", () => {
  const f = fixture();
  try {
    assert.throws(() => f.queue.claim("" as never, now), /invalid_worker_id/);
    assert.throws(() => f.queue.claim(null as never, now), /invalid_worker_id/);
  } finally { f.close(); }
});

test("SQLite worker claims fail closed when the runtime fencing sequence is exhausted", () => {
  const f = fixture();
  try {
    f.db.prepare("UPDATE aee_worker_runtime_sequence SET fencing_token=? WHERE id='global'")
      .run(Number.MAX_SAFE_INTEGER);
    f.queue.enqueue(task("sequence-exhaustion-claim"));
    f.queue.enqueue(task("sequence-exhaustion-claim-task"));
    assert.throws(
      () => f.queue.claim(worker.id, now),
      /worker_runtime_fencing_sequence_exhausted_or_missing/,
    );
    assert.throws(
      () => f.queue.claimTask("sequence-exhaustion-claim-task", worker.id, now),
      /worker_runtime_fencing_sequence_exhausted_or_missing/,
    );
    assert.equal(f.queue.getTask("sequence-exhaustion-claim")?.status, "queued");
    assert.equal(f.queue.getTask("sequence-exhaustion-claim-task")?.status, "queued");
    assert.equal(
      (f.db.prepare("SELECT fencing_token FROM aee_worker_runtime_sequence WHERE id='global'").get() as { fencing_token: number }).fencing_token,
      Number.MAX_SAFE_INTEGER,
    );
  } finally { f.close(); }
});

test("claims are atomic, fenced and stale claims cannot complete", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("claim-task"));
    const first = f.queue.claim(worker.id, now, 100)!;
    assert.ok(first);
    assert.equal(f.queue.claim(worker.id, now, 100), null);
    const expiredAt = new Date(now.getTime() + 101);
    assert.equal(f.queue.reapExpired(expiredAt), 1);
    const second = f.queue.claim(worker.id, expiredAt, 100)!;
    assert.ok(second.fencingToken > first.fencingToken);
    assert.throws(() => f.queue.complete("claim-task", first, { ok: true }, expiredAt), /stale_or_invalid_worker_lease/);
    f.queue.complete("claim-task", second, { ok: true }, new Date(expiredAt.getTime() + 1));
    assert.equal(f.queue.getTask("claim-task")?.status, "completed");
  } finally { f.close(); }
});

test("SQLite reclaimed leases reject stale renew and fail operations", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("reclaim-stale-mutations"));
    const first = f.queue.claim(worker.id, now, 100)!;
    const reclaimedAt = new Date(now.getTime() + 101);
    assert.equal(f.queue.reapExpired(reclaimedAt), 1);
    const second = f.queue.claim(worker.id, reclaimedAt, 100)!;
    assert.ok(second.fencingToken > first.fencingToken);

    assert.throws(
      () => f.queue.renewLease("reclaim-stale-mutations", first, new Date(reclaimedAt.getTime() + 1), 100),
      /stale_or_invalid_worker_lease/,
    );
    assert.throws(
      () => f.queue.fail("reclaim-stale-mutations", first, "stale failure", new Date(reclaimedAt.getTime() + 1)),
      /stale_or_invalid_worker_lease/,
    );
    f.queue.complete("reclaim-stale-mutations", second, { ok: true }, new Date(reclaimedAt.getTime() + 2));
    assert.equal(f.queue.getTask("reclaim-stale-mutations")?.status, "completed");
  } finally { f.close(); }
});

test("SQLite queue rejects non-string worker failure reasons without changing the lease", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("invalid-failure-reason"));
    const assignment = f.queue.claim(worker.id, now, 10_000)!;
    assert.throws(
      () => f.queue.fail("invalid-failure-reason", assignment, null as never, now),
      /invalid_worker_error/,
    );
    assert.equal(f.queue.getTask("invalid-failure-reason")?.status, "leased");
    assert.equal(f.queue.getTask("invalid-failure-reason")?.lastError, null);
  } finally { f.close(); }
});

test("disabled workers cannot claim and failed work is retried then dead-lettered", () => {
  const f = fixture();
  try {
    f.queue.setWorkerStatus(worker.id, "suspended", now);
    f.queue.enqueue(task("retry-task"), 2);
    assert.equal(f.queue.claim(worker.id, now, 100), null);
    f.queue.setWorkerStatus(worker.id, "enabled", now);
    const first = f.queue.claim(worker.id, now, 100)!;
    f.queue.fail("retry-task", first, "temporary failure", new Date(now.getTime() + 1));
    assert.equal(f.queue.getTask("retry-task")?.status, "queued");
    const second = f.queue.claim(worker.id, new Date(now.getTime() + 2), 100)!;
    f.queue.fail("retry-task", second, "permanent failure", new Date(now.getTime() + 3));
    assert.equal(f.queue.getTask("retry-task")?.status, "dead_letter");
  } finally { f.close(); }
});


test("SQLite task enqueue replays only the exact immutable task and retry budget", () => {
  const f = fixture();
  try {
    const original = task("enqueue-idempotency-task");
    const first = f.queue.enqueue(original, 3);
    const replay = f.queue.enqueue(original, 3);
    assert.equal(first.task.id, replay.task.id);
    assert.equal(replay.status, "queued");
    assert.throws(
      () => f.queue.enqueue({ ...original, payload: { target: "different-target" } }, 3),
      /worker_task_idempotency_conflict/,
    );
    assert.throws(
      () => f.queue.enqueue(original, 4),
      /worker_task_idempotency_conflict/,
    );
    assert.equal(f.queue.listTasks().length, 1);
  } finally { f.close(); }
});


test("SQLite worker lifecycle uses compare-and-set transitions and blocks direct enablement", () => {
  const f = fixture();
  try {
    assert.throws(
      () => f.queue.registerWorker({ ...worker, id: "direct-enabled" }, "enabled", now),
      /worker_registration_must_start_registered/,
    );
    f.queue.transitionWorkerStatus(worker.id, "enabled", "suspended", now);
    assert.throws(
      () => f.queue.transitionWorkerStatus(worker.id, "enabled", "suspended", now),
      /worker_status_conflict/,
    );
    assert.throws(
      () => f.queue.transitionWorkerStatus(worker.id, "registered", "enabled", now),
      /worker_status_conflict/,
    );
    f.queue.transitionWorkerStatus(worker.id, "suspended", "enabled", now);
    assert.throws(
      () => f.queue.transitionWorkerStatus(worker.id, "enabled", "retired", now),
      /invalid_worker_status_transition/,
    );
  } finally { f.close(); }
});

test("SQLite worker retirement refuses active leases", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("active-lease-retirement"));
    const assignment = f.queue.claim(worker.id, now, 30_000)!;
    f.queue.transitionWorkerStatus(worker.id, "enabled", "suspended", now);
    assert.throws(
      () => f.queue.transitionWorkerStatus(worker.id, "suspended", "retired", now),
      /worker_has_active_leases/,
    );
    assert.equal(
      (f.db.prepare("SELECT status FROM aee_workers WHERE id=?").get(worker.id) as { status: string }).status,
      "suspended",
    );
    // Lease remains intact; retirement did not invalidate active work.
    assert.equal(f.queue.getTask(assignment.taskId)?.status, "leased");
  } finally { f.close(); }
});


test("legacy SQLite setWorkerStatus cannot bypass the guarded lifecycle graph", () => {
  const f = fixture();
  try {
    f.queue.setWorkerStatus(worker.id, "suspended", now);
    assert.equal(
      (f.db.prepare("SELECT status FROM aee_workers WHERE id=?").get(worker.id) as { status: string }).status,
      "suspended",
    );
    assert.throws(
      () => f.queue.setWorkerStatus(worker.id, "registered", now),
      /invalid_worker_status_transition/,
    );
    assert.equal(
      (f.db.prepare("SELECT status FROM aee_workers WHERE id=?").get(worker.id) as { status: string }).status,
      "suspended",
    );
  } finally { f.close(); }
});


test("SQLite catalog re-registration cannot overwrite an enabled worker definition", () => {
  const f = fixture();
  try {
    f.queue.registerWorker({ ...worker, name: "attempted replacement" }, "registered", now);
    const row = f.db.prepare("SELECT status,definition_json FROM aee_workers WHERE id=?").get(worker.id) as {
      status: string; definition_json: string;
    };
    assert.equal(row.status, "enabled");
    assert.equal(JSON.parse(row.definition_json).name, worker.name);
  } finally { f.close(); }
});

test("SQLite persistence boundary rejects self-approving worker definitions", () => {
  const f = fixture();
  try {
    assert.throws(
      () => f.queue.registerWorker({
        ...worker,
        id: "self-approving-worker",
        capabilities: [...worker.capabilities, "aee:governance:approve"],
      } as never, "registered", now),
      /invalid_worker_definition/,
    );
    assert.equal(
      f.db.prepare("SELECT 1 FROM aee_workers WHERE id=?").get("self-approving-worker"),
      undefined,
    );
  } finally { f.close(); }
});

test("SQLite persistence boundary rejects accessor-backed worker definitions without invoking them", () => {
  const f = fixture();
  try {
    let invoked = false;
    const hostile = Object.defineProperties({}, {
      id: { enumerable: true, get() { invoked = true; return "hostile-worker"; } },
      name: { enumerable: true, value: "Hostile worker" },
      team: { enumerable: true, value: "security" },
      specialty: { enumerable: true, value: "test" },
      capabilities: { enumerable: true, value: ["aee:read"] },
      risk: { enumerable: true, value: "read_only" },
      prohibited: { enumerable: true, value: [...worker.prohibited] },
    });
    assert.throws(
      () => f.queue.registerWorker(hostile as never, "registered", now),
      /invalid_worker_definition/,
    );
    assert.equal(invoked, false);
  } finally { f.close(); }
});

test("SQLite dead-letter requeue resets retry budget but never revives expired tasks", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("live-dead-letter-requeue"), 1);
    const lease = f.queue.claim(worker.id, now, 100)!;
    f.queue.fail("live-dead-letter-requeue", lease, "retry budget exhausted", new Date(now.getTime() + 1));
    assert.equal(f.queue.getTask("live-dead-letter-requeue")?.status, "dead_letter");
    assert.equal(f.queue.requeue("live-dead-letter-requeue", new Date(now.getTime() + 2)), true);
    assert.equal(f.queue.getTask("live-dead-letter-requeue")?.status, "queued");
    assert.equal(f.queue.getTask("live-dead-letter-requeue")?.attempts, 0);

    const expired = {
      ...task("expired-dead-letter-requeue"),
      deadlineAt: new Date(now.getTime() + 10),
    };
    f.queue.enqueue(expired, 1);
    const expiredLease = f.queue.claim(worker.id, now, 30_000)!;
    assert.ok(expiredLease);
    f.queue.reapExpired(new Date(now.getTime() + 10));
    assert.equal(f.queue.getTask(expired.id)?.status, "dead_letter");
    assert.equal(f.queue.requeue(expired.id, new Date(now.getTime() + 10)), false);
    assert.equal(f.queue.getTask(expired.id)?.status, "dead_letter");
  } finally { f.close(); }
});

test("SQLite expired leased tasks are dead-lettered instead of being retried", () => {
  const f = fixture();
  try {
    const expired = {
      ...task("expired-leased-task"),
      deadlineAt: new Date(now.getTime() + 10),
    };
    f.queue.enqueue(expired, 3);
    const assignment = f.queue.claim(worker.id, now, 30_000)!;
    assert.ok(assignment);
    const reaped = f.queue.reapExpired(new Date(now.getTime() + 10));
    assert.equal(reaped, 1);
    const record = f.queue.getTask(expired.id);
    assert.equal(record?.status, "dead_letter");
    assert.equal(record?.lastError, "task_deadline_expired");
    assert.equal(record?.assignment, null);
    assert.equal(f.queue.reapExpired(new Date(now.getTime() + 10)), 0);
  } finally { f.close(); }
});

test("expired queued SQLite tasks are dead-lettered instead of remaining permanently queued", () => {
  const f = fixture();
  try {
    const expired = {
      ...task("expired-queued-task"),
      deadlineAt: new Date(now.getTime() + 10),
    };
    f.queue.enqueue(expired);
    assert.equal(f.queue.reapExpired(new Date(now.getTime() + 10)), 1);
    const record = f.queue.getTask(expired.id);
    assert.equal(record?.status, "dead_letter");
    assert.equal(record?.lastError, "task_deadline_expired");
    assert.equal(record?.assignment, null);
  } finally { f.close(); }
});

test("SQLite rejects failure reports after lease expiry and reaps the task", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("expired-after-handler-failure"), 3);
    const assignment = f.queue.claim(worker.id, now, 30_000)!;
    assert.ok(assignment);
    // An expired lease must not be able to mutate protected task state, even
    // when the worker presents the fencing token it originally received.
    assert.throws(
      () => f.queue.fail("expired-after-handler-failure", assignment, "handler_timeout",
        new Date(now.getTime() + 60_001)),
      /stale_or_invalid_worker_lease/,
    );
    assert.equal(f.queue.getTask("expired-after-handler-failure")?.status, "leased");
    assert.equal(f.queue.reapExpired(new Date(now.getTime() + 60_001)), 1);
    const record = f.queue.getTask("expired-after-handler-failure");
    assert.equal(record?.status, "dead_letter");
    assert.equal(record?.lastError, "task_deadline_expired");
  } finally { f.close(); }
});


test("SQLite completion rejects non-object results before state mutation", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("invalid-result-task"));
    const assignment = f.queue.claim(worker.id, now, 10_000)!;
    assert.throws(() => f.queue.complete("invalid-result-task", assignment, [] as never, now), /invalid_worker_result/);
    assert.equal(f.queue.getTask("invalid-result-task")?.status, "leased");
    assert.equal(f.queue.getTask("invalid-result-task")?.result, null);
  } finally { f.close(); }
});

test("SQLite queue rejects hostile lease shapes without leaking TypeErrors", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("hostile-lease-task"));
    const assignment = f.queue.claim(worker.id, now, 10_000)!;
    for (const malformed of [
      null,
      { ...assignment, leaseExpiresAt: undefined },
      { ...assignment, fencingToken: Number.MAX_SAFE_INTEGER + 1 },
      { ...assignment, workerId: "" },
    ]) {
      assert.throws(
        () => f.queue.complete("hostile-lease-task", malformed as never, { ok: true }, now),
        /stale_or_invalid_worker_lease/,
      );
    }
    assert.equal(f.queue.getTask("hostile-lease-task")?.status, "leased");
  } finally { f.close(); }
});

test("SQLite queue date validation ignores overridden Date methods", () => {
  const f = fixture();
  try {
    const hostileNow = new Date(now);
    Object.defineProperty(hostileNow, "getTime", {
      value: () => { throw new Error("untrusted method executed"); },
    });
    f.queue.enqueue(task("hostile-date-lease-task"));
    const assignment = f.queue.claim(worker.id, hostileNow, 1_000)!;
    assert.ok(assignment);
    const hostileCompletionTime = new Date(now.getTime() + 1);
    Object.defineProperty(hostileCompletionTime, "getTime", {
      value: () => { throw new Error("untrusted method executed"); },
    });
    assert.doesNotThrow(
      () => f.queue.complete("hostile-date-lease-task", assignment, { ok: true }, hostileCompletionTime),
    );
    assert.equal(f.queue.getTask("hostile-date-lease-task")?.status, "completed");
  } finally { f.close(); }
});

test("SQLite queue rejects lease timestamp overflow before claiming work", () => {
  const f = fixture();
  try {
    const nearLimit = new Date(8_640_000_000_000_000);
    f.queue.enqueue({
      ...task("lease-overflow-task"),
      createdAt: new Date(8_639_999_999_000_000),
      deadlineAt: new Date(8_640_000_000_000_000),
    });
    assert.throws(() => f.queue.claim(worker.id, nearLimit, 2_000_000), /invalid_lease_ms/);
    assert.equal(f.queue.getTask("lease-overflow-task")?.status, "queued");
  } finally { f.close(); }
});


test("SQLite persistence boundary rejects coercible non-string risk without invoking it", () => {
  const f = fixture();
  try {
    let invoked = false;
    const hostileRisk = { toString() { invoked = true; return "read_only"; } };
    assert.throws(
      () => f.queue.registerWorker({ ...worker, id: "hostile-risk-worker", risk: hostileRisk } as never, "registered", now),
      /invalid_worker_definition/,
    );
    assert.equal(invoked, false);
    assert.equal(f.db.prepare("SELECT 1 FROM aee_workers WHERE id=?").get("hostile-risk-worker"), undefined);
  } finally { f.close(); }
});


test("SQLite lease renewal preserves fencing and rejects stale or malformed assignments", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("renewal-task"));
    const first = f.queue.claim(worker.id, now, 100)!;
    const renewed = f.queue.renewLease("renewal-task", first, new Date(now.getTime() + 10), 200);
    assert.equal(renewed.fencingToken, first.fencingToken);
    assert.equal(renewed.leaseExpiresAt.getTime(), now.getTime() + 210);
    assert.throws(
      () => f.queue.renewLease("renewal-task", { ...first, fencingToken: first.fencingToken - 1 }, new Date(now.getTime() + 20), 100),
      /stale_or_invalid_worker_lease/,
    );
    assert.throws(
      () => f.queue.renewLease("renewal-task", null as never, new Date(now.getTime() + 20), 100),
      /stale_or_invalid_worker_lease/,
    );
    assert.throws(
      () => f.queue.renewLease("renewal-task", renewed, new Date(now.getTime() + 211), 100),
      /stale_or_invalid_worker_lease/,
    );
  } finally { f.close(); }
});

test("SQLite fail retryable:false dead-letters immediately with cleared lease", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("f3-perm"));
    const a = f.queue.claim(worker.id, now, 30_000)!;
    f.queue.fail("f3-perm", a, "permanent", new Date(now.getTime() + 1), { retryable: false });
    const r = f.queue.getTask("f3-perm")!;
    assert.equal(r.status, "dead_letter");
    assert.equal(r.attempts, 1);
    assert.equal(r.assignment, null);
    assert.equal(r.lastError, "permanent");
  } finally { f.close(); }
});

test("SQLite fail notBeforeMs defers claim until available", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("f3-defer"));
    const a = f.queue.claim(worker.id, now, 30_000)!;
    const notBefore = now.getTime() + 5_000;
    f.queue.fail("f3-defer", a, "transient", new Date(now.getTime() + 1), { notBeforeMs: notBefore });
    assert.equal(f.queue.getTask("f3-defer")!.status, "queued");
    assert.equal(f.queue.claim(worker.id, new Date(notBefore - 1), 30_000), null);
    const a2 = f.queue.claim(worker.id, new Date(notBefore), 30_000);
    assert.equal(a2?.taskId, "f3-defer");
  } finally { f.close(); }
});

test("SQLite claim paginates past ineligible queued tasks (F2)", () => {
  const f = fixture();
  try {
    for (let i = 0; i < 150; i++) {
      f.queue.enqueue({ ...task(`nope-${i}`), requiredCapabilities: ["aee:governance:approve"] as never });
    }
    f.queue.enqueue(task("yes-150"));
    const a = f.queue.claim(worker.id, now, 30_000);
    assert.equal(a?.taskId, "yes-150");
  } finally { f.close(); }
});

test("SQLite requeue preserves total_attempts and clears lease state", () => {
  const f = fixture();
  try {
    f.queue.enqueue({ ...task("f7"), maxAttempts: 1 } as never, 1);
    const a = f.queue.claim(worker.id, now, 30_000)!;
    f.queue.fail("f7", a, "boom", new Date(now.getTime() + 1));
    assert.equal(f.queue.getTask("f7")!.status, "dead_letter");
    // total_attempts should be >= attempts (1)
    const before = (f.db.prepare("SELECT total_attempts, attempts FROM aee_worker_tasks WHERE id=?").get("f7") as any);
    assert.equal(before.attempts, 1);
    assert.equal(before.total_attempts, 1);
    assert.equal(f.queue.requeue("f7", new Date(now.getTime() + 2)), true);
    const after = (f.db.prepare("SELECT total_attempts, attempts, status, available_at_ms, last_error, worker_id, fencing_token FROM aee_worker_tasks WHERE id=?").get("f7") as any);
    assert.equal(after.status, "queued");
    assert.equal(after.attempts, 0);
    assert.equal(after.total_attempts, 1);
    assert.equal(after.available_at_ms, 0);
    assert.equal(after.last_error, "requeued_by_operator");
    assert.equal(after.worker_id, null);
    assert.equal(after.fencing_token, null);
  } finally { f.close(); }
});

test("SQLite duplicate fail with same assignment is stale and does not change state", () => {
  const f = fixture();
  try {
    f.queue.enqueue(task("f3-dup"));
    const a = f.queue.claim(worker.id, now, 30_000)!;
    f.queue.fail("f3-dup", a, "first", new Date(now.getTime() + 1), { retryable: false });
    assert.throws(() => f.queue.fail("f3-dup", a, "second", new Date(now.getTime() + 2)), /stale_or_invalid_worker_lease/);
    assert.equal(f.queue.getTask("f3-dup")!.status, "dead_letter");
    assert.equal(f.queue.getTask("f3-dup")!.lastError, "first");
  } finally { f.close(); }
});
