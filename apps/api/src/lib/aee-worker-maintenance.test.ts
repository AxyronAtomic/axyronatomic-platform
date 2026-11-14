import test from "node:test";
import assert from "node:assert/strict";
import type { AuthorizationService } from "@axyron/aee";
import type { AeeWorkerTask } from "@axyron/aee-contracts";
import {
  completeApiAeeWorkerTask,
  createApiAeeWorkerDispatchAuthorizer,
  createApiAeeWorkerDispatchRuntime,
  createApiAeeWorkerGovernance,
  enqueueApiAeeWorkerTask,
  transitionApiAeeWorkerStatus,
} from "./aee-worker-maintenance.ts";

function fakePool(options: { failUpdate?: boolean } = {}) {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("SELECT * FROM aee_auth_requests")) return { rows: [], rowCount: 0 };
      if (sql.startsWith("SELECT * FROM aee_worker_tasks")) return { rows: [{ task_json: JSON.stringify({ id: "task-01", type: "security.audit", requiredCapabilities: ["aee:security_audit"], risk: "read_only", payload: { scope: "repo" }, createdAt: "2030-01-01T00:00:00.000Z", deadlineAt: "2030-01-02T00:00:00.000Z" }), status: "queued", attempts: 0, max_attempts: 3, worker_id: null, assigned_at_ms: null, lease_expires_at_ms: null, fencing_token: null, result_json: null, last_error: null }], rowCount: 1 };
      if (sql.startsWith("SELECT status,worker_id,lease_expires_at_ms,fencing_token FROM aee_worker_tasks")) {
        return { rows: [{ status: "leased", worker_id: "worker-01", lease_expires_at_ms: 1893456005000, fencing_token: 7 }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE aee_worker_tasks SET status='completed'")) {
        if (options.failUpdate) throw new Error("simulated_worker_completion_failure");
        return { rows: [], rowCount: 1 };
      }
      if (sql.startsWith("SELECT status FROM aee_workers")) {
        return { rows: [{ status: "registered" }], rowCount: 1 };
      }
      if (sql.startsWith("UPDATE aee_workers")) {
        if (options.failUpdate) throw new Error("simulated_worker_update_failure");
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    release() { statements.push("RELEASE"); },
  };
  return {
    statements,
    pool: { async connect() { return client; } } as never,
  };
}

test("worker lifecycle authorization and status update share one PostgreSQL transaction", async () => {
  const fixture = fakePool();
  const calls: unknown[] = [];
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }, input: unknown) {
      await tx.getAuthorizationRequest("auth-1");
      calls.push(input);
      return { consumed: true, requestId: "auth-1", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const result = await transitionApiAeeWorkerStatus(fixture.pool, {
    authorization,
    requestId: "auth-1",
    actorId: "operator-1",
    nonce: "worker-enable-nonce-1",
    workerId: "worker-01",
    expected: "registered",
    next: "enabled",
    now: new Date("2030-01-01T00:00:00.000Z"),
  });
  assert.deepEqual(result, { workerId: "worker-01", status: "enabled" });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    requestId: "auth-1",
    actorId: "operator-1",
    nonce: "worker-enable-nonce-1",
    engine: "atomic_core",
    action: "worker_enable",
    resource: { type: "aee_worker", id: "worker-01" },
    payload: { workerId: "worker-01", expected: "registered", next: "enabled" },
    allowConsumedReplay: true,
  });
  assert.equal(fixture.statements[0], "BEGIN");
  assert.ok(fixture.statements.some((sql) => sql.startsWith("SELECT * FROM aee_auth_requests")));
  assert.ok(fixture.statements.some((sql) => sql.startsWith("SELECT status FROM aee_workers")));
  assert.ok(fixture.statements.some((sql) => sql.startsWith("UPDATE aee_workers")));
  assert.equal(fixture.statements.at(-2), "COMMIT");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});

test("worker lifecycle update failure rolls back the consumed authorization", async () => {
  const fixture = fakePool({ failUpdate: true });
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }) {
      await tx.getAuthorizationRequest("auth-2");
      return { consumed: true, requestId: "auth-2", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  await assert.rejects(
    transitionApiAeeWorkerStatus(fixture.pool, {
      authorization,
      requestId: "auth-2",
      actorId: "operator-1",
      nonce: "worker-enable-nonce-2",
      workerId: "worker-02",
      expected: "registered",
      next: "enabled",
    }),
    /simulated_worker_update_failure/,
  );
  assert.equal(fixture.statements[0], "BEGIN");
  assert.equal(fixture.statements.at(-2), "ROLLBACK");
  assert.equal(fixture.statements.at(-1), "RELEASE");
  assert.ok(!fixture.statements.includes("COMMIT"));
});


test("worker lifecycle authorization denial rolls back before changing worker status", async () => {
  const fixture = fakePool();
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }) {
      await tx.getAuthorizationRequest("auth-denied");
      return { consumed: false, requestId: "auth-denied", reason: "already_consumed" };
    },
  } as unknown as AuthorizationService;
  await assert.rejects(
    transitionApiAeeWorkerStatus(fixture.pool, {
      authorization,
      requestId: "auth-denied",
      actorId: "operator-1",
      nonce: "worker-enable-denied-1",
      workerId: "worker-03",
      expected: "registered",
      next: "enabled",
    }),
    /worker_transition_authorization_not_consumed/,
  );
  assert.ok(fixture.statements.some((sql) => sql.startsWith("SELECT * FROM aee_auth_requests")));
  assert.ok(!fixture.statements.some((sql) => sql.startsWith("SELECT status FROM aee_workers")));
  assert.ok(!fixture.statements.some((sql) => sql.startsWith("UPDATE aee_workers")));
  assert.equal(fixture.statements.at(-2), "ROLLBACK");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});


test("worker task authorization and durable enqueue share one PostgreSQL transaction", async () => {
  const fixture = fakePool();
  let authorizationInput: unknown;
  const task: AeeWorkerTask = {
    id: "task-01",
    type: "security.audit",
    requiredCapabilities: ["aee:security_audit"],
    risk: "read_only",
    payload: { scope: "repo" },
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
    deadlineAt: new Date("2030-01-02T00:00:00.000Z"),
  };
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }, input: unknown) {
      await tx.getAuthorizationRequest("enqueue-auth-1");
      authorizationInput = input;
      return { consumed: true, requestId: "enqueue-auth-1", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const result = await enqueueApiAeeWorkerTask(fixture.pool, {
    authorization,
    requestId: "enqueue-auth-1",
    actorId: "operator-1",
    nonce: "enqueue-worker-task-nonce-1",
    task,
  });
  assert.equal(result.task.id, task.id);
  assert.equal(result.status, "queued");
  assert.deepEqual(authorizationInput, {
    requestId: "enqueue-auth-1",
    actorId: "operator-1",
    nonce: "enqueue-worker-task-nonce-1",
    engine: "atomic_core",
    action: "worker_task_enqueue",
    resource: { type: "aee_worker", id: "task-01" },
    payload: { task, maxAttempts: 3 },
    allowConsumedReplay: true,
  });
  assert.equal(fixture.statements[0], "BEGIN");
  assert.ok(fixture.statements.some((sql) => sql.startsWith("SELECT * FROM aee_auth_requests")));
  assert.ok(fixture.statements.some((sql) => sql.startsWith("INSERT INTO aee_worker_tasks")));
  assert.ok(fixture.statements.some((sql) => sql.startsWith("SELECT * FROM aee_worker_tasks")));
  assert.equal(fixture.statements.at(-2), "COMMIT");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});

test("worker task authorization denial prevents task insertion", async () => {
  const fixture = fakePool();
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }) {
      await tx.getAuthorizationRequest("enqueue-auth-denied");
      return { consumed: false, requestId: "enqueue-auth-denied", reason: "already_consumed" };
    },
  } as unknown as AuthorizationService;
  await assert.rejects(
    enqueueApiAeeWorkerTask(fixture.pool, {
      authorization,
      requestId: "enqueue-auth-denied",
      actorId: "operator-1",
      nonce: "enqueue-worker-task-denied-1",
      task: {
        id: "task-denied",
        type: "security.audit",
        requiredCapabilities: ["aee:security_audit"],
        risk: "read_only",
        payload: {},
        createdAt: new Date("2030-01-01T00:00:00.000Z"),
        deadlineAt: new Date("2030-01-02T00:00:00.000Z"),
      },
    }),
    /worker_enqueue_authorization_not_consumed/,
  );
  assert.ok(!fixture.statements.some((sql) => sql.startsWith("INSERT INTO aee_worker_tasks")));
  assert.equal(fixture.statements.at(-2), "ROLLBACK");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});


test("API governance facade is wired to the atomic PostgreSQL lifecycle executor", async () => {
  const fixture = fakePool();
  const authorization = {
    async authorize() { return { executionPermitted: true } as never; },
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }) {
      await tx.getAuthorizationRequest("facade-auth-1");
      return { consumed: true, requestId: "facade-auth-1", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const governance = createApiAeeWorkerGovernance(fixture.pool, authorization);
  const payload = { workerId: "worker-01", expected: "registered", next: "enabled" };
  const request = await governance.request({
    actorId: "operator-1", action: "worker_enable", resourceId: "worker-01",
    payload, nonce: "facade-request-nonce-1", idempotencyKey: "facade-request-idem-1",
  });
  await governance.transition({
    actorId: "operator-1", action: "worker_enable", resourceId: "worker-01",
    payload, nonce: "facade-request-nonce-1", idempotencyKey: "facade-request-idem-1",
    expected: "registered", next: "enabled", requestId: request.requestId,
    consumeNonce: "facade-consume-nonce-1",
  });
  assert.ok(fixture.statements.includes("BEGIN"));
  assert.ok(fixture.statements.includes("COMMIT"));
  assert.ok(fixture.statements.some((sql) => sql.startsWith("UPDATE aee_workers")));
});


test("worker completion authorization and task/outbox writes share one transaction", async () => {
  const fixture = fakePool();
  let authorizationInput: unknown;
  const assignment = {
    taskId: "task-complete-01",
    workerId: "worker-01",
    assignedAt: new Date("2030-01-01T00:00:00.000Z"),
    leaseExpiresAt: new Date("2030-01-01T00:00:05.000Z"),
    fencingToken: 7,
  };
  const completion = {
    taskId: assignment.taskId,
    assignment,
    result: { findings: 2 },
    event: { id: "completion-event-01", team: "security", topic: "worker.task.completed", payload: { taskId: assignment.taskId } },
    now: new Date("2030-01-01T00:00:01.000Z"),
  };
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }, input: unknown) {
      await tx.getAuthorizationRequest("complete-auth-1");
      authorizationInput = input;
      return { consumed: true, requestId: "complete-auth-1", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  await completeApiAeeWorkerTask(fixture.pool, {
    ...completion,
    authorization,
    requestId: "complete-auth-1",
    actorId: "operator-1",
    nonce: "complete-worker-task-nonce-1",
  });
  assert.deepEqual(authorizationInput, {
    requestId: "complete-auth-1",
    actorId: "operator-1",
    nonce: "complete-worker-task-nonce-1",
    engine: "atomic_core",
    action: "worker_task_complete",
    resource: { type: "aee_worker", id: assignment.taskId },
    payload: {
      taskId: assignment.taskId,
      workerId: assignment.workerId,
      fencingToken: assignment.fencingToken,
      leaseExpiresAt: assignment.leaseExpiresAt.toISOString(),
      result: completion.result,
      event: completion.event,
      now: completion.now.toISOString(),
    },
    allowConsumedReplay: true,
  });
  assert.equal(fixture.statements[0], "BEGIN");
  assert.ok(fixture.statements.some(sql => sql.startsWith("SELECT * FROM aee_auth_requests")));
  assert.ok(fixture.statements.some(sql => sql.startsWith("SELECT status,worker_id,lease_expires_at_ms,fencing_token FROM aee_worker_tasks")));
  assert.ok(fixture.statements.some(sql => sql.startsWith("UPDATE aee_worker_tasks SET status='completed'")));
  assert.ok(fixture.statements.some(sql => sql.startsWith("INSERT INTO aee_worker_outbox")));
  assert.equal(fixture.statements.at(-2), "COMMIT");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});

test("worker completion authorization denial prevents task completion and outbox publication", async () => {
  const fixture = fakePool();
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }) {
      await tx.getAuthorizationRequest("complete-auth-denied");
      return { consumed: false, requestId: "complete-auth-denied", reason: "already_consumed" };
    },
  } as unknown as AuthorizationService;
  const assignment = {
    taskId: "task-complete-denied",
    workerId: "worker-01",
    owner: "worker-runner-1",
    assignedAt: new Date("2030-01-01T00:00:00.000Z"),
    leaseExpiresAt: new Date("2030-01-01T00:00:05.000Z"),
    fencingToken: 7,
  };
  await assert.rejects(completeApiAeeWorkerTask(fixture.pool, {
    taskId: assignment.taskId,
    assignment,
    result: {},
    event: { id: "completion-event-denied", team: "security", topic: "worker.task.completed", payload: {} },
    authorization,
    requestId: "complete-auth-denied",
    actorId: "operator-1",
    nonce: "complete-worker-task-denied-1",
  }), /worker_completion_authorization_not_consumed/);
  assert.ok(!fixture.statements.some(sql => sql.startsWith("UPDATE aee_worker_tasks SET status='completed'")));
  assert.ok(!fixture.statements.some(sql => sql.startsWith("INSERT INTO aee_worker_outbox")));
  assert.equal(fixture.statements.at(-2), "ROLLBACK");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});

test("worker dispatch consumes event-scoped approval before handler authorization", async () => {
  const fixture = fakePool();
  let consumedInput: unknown;
  const authorization = {
    async consumeForActionInTransaction(tx: { getAuthorizationRequest(id: string): Promise<unknown> }, input: unknown) {
      await tx.getAuthorizationRequest("dispatch-auth-01");
      consumedInput = input;
      return { consumed: true, requestId: "dispatch-auth-01", reason: "authorization_consumed" };
    },
  } as unknown as AuthorizationService;
  const authorize = createApiAeeWorkerDispatchAuthorizer(
    fixture.pool,
    authorization,
    async (input) => {
      assert.deepEqual(input, {
        workerId: "worker-06",
        eventId: "event-security-01",
        team: "security",
        topic: "security.scan.completed",
        requiredCapability: "aee:security_audit",
      });
      return { requestId: "dispatch-auth-01", actorId: "operator-1", nonce: "dispatch-consume-nonce-01" };
    },
  );
  const permitted = await authorize({
    workerId: "worker-06",
    team: "security",
    requiredCapability: "aee:security_audit",
    event: {
      id: "event-security-01", team: "security", topic: "security.scan.completed",
      payload: { findings: 1 }, status: "leased", attempts: 1, maxAttempts: 3,
      availableAt: new Date("2030-01-01T00:00:00.000Z"), leaseOwner: "dispatcher-1",
      leaseExpiresAt: new Date("2030-01-01T00:00:30.000Z"), fencingToken: 2,
      lastError: null, createdAt: new Date("2030-01-01T00:00:00.000Z"),
    },
  });
  assert.equal(permitted, true);
  assert.deepEqual(consumedInput, {
    requestId: "dispatch-auth-01",
    actorId: "operator-1",
    nonce: "dispatch-consume-nonce-01",
    engine: "atomic_core",
    action: "worker_dispatch",
    resource: { type: "aee_worker", id: "worker-06" },
    payload: {
      workerId: "worker-06",
      eventId: "event-security-01",
      team: "security",
      topic: "security.scan.completed",
      requiredCapability: "aee:security_audit",
    },
    allowConsumedReplay: true,
  });
  assert.equal(fixture.statements[0], "BEGIN");
  assert.equal(fixture.statements.at(-2), "COMMIT");
  assert.equal(fixture.statements.at(-1), "RELEASE");
});

test("worker dispatch denies execution when no approved request can be resolved", async () => {
  const fixture = fakePool();
  let consumeCalls = 0;
  const authorization = {
    async consumeForActionInTransaction() { consumeCalls += 1; return { consumed: true } as never; },
  } as unknown as AuthorizationService;
  const authorize = createApiAeeWorkerDispatchAuthorizer(
    fixture.pool, authorization, async () => null,
  );
  const permitted = await authorize({
    workerId: "worker-06",
    team: "security",
    requiredCapability: "aee:security_audit",
    event: {
      id: "event-security-02", team: "security", topic: "security.scan.completed",
      payload: {}, status: "leased", attempts: 1, maxAttempts: 3,
      availableAt: new Date("2030-01-01T00:00:00.000Z"), leaseOwner: "dispatcher-1",
      leaseExpiresAt: new Date("2030-01-01T00:00:30.000Z"), fencingToken: 3,
      lastError: null, createdAt: new Date("2030-01-01T00:00:00.000Z"),
    },
  });
  assert.equal(permitted, false);
  assert.equal(consumeCalls, 0);
  assert.equal(fixture.statements.length, 0);
});

test("worker governance facade can request event-scoped dispatch approval", async () => {
  const fixture = fakePool();
  let requestInput: unknown;
  const authorization = {
    async authorize(input: unknown) {
      requestInput = input;
      return { requestId: "dispatch-request-01", executionPermitted: false } as never;
    },
    async consumeForActionInTransaction() { return { consumed: false } as never; },
  } as unknown as AuthorizationService;
  const governance = createApiAeeWorkerGovernance(fixture.pool, authorization);
  await governance.request({
    actorId: "operator-1",
    action: "worker_dispatch",
    resourceId: "worker-06",
    payload: {
      workerId: "worker-06",
      eventId: "event-security-01",
      team: "security",
      topic: "security.scan.completed",
      requiredCapability: "aee:security_audit",
    },
    nonce: "dispatch-request-nonce-01",
    idempotencyKey: "dispatch-request-idem-01",
  });
  assert.deepEqual(requestInput, {
    actorId: "operator-1",
    engine: "atomic_core",
    action: "worker_dispatch",
    resource: { type: "aee_worker", id: "worker-06" },
    payload: {
      workerId: "worker-06",
      eventId: "event-security-01",
      team: "security",
      topic: "security.scan.completed",
      requiredCapability: "aee:security_audit",
    },
    nonce: "dispatch-request-nonce-01",
    idempotencyKey: "dispatch-request-idem-01",
  });
});

test("API dispatch runtime requires reviewed routes and composes durable dependencies", () => {
  const fixture = fakePool();
  const authorization = {} as AuthorizationService;
  const resolveApproval = async () => null;
  assert.throws(
    () => createApiAeeWorkerDispatchRuntime(fixture.pool, authorization, resolveApproval, []),
    /worker_dispatch_routes_required/,
  );
  const dispatcher = createApiAeeWorkerDispatchRuntime(
    fixture.pool,
    authorization,
    resolveApproval,
    [{
      workerId: "worker-06",
      team: "security",
      topic: "security.scan.completed",
      requiredCapability: "aee:security_audit",
      handler: async () => {},
    }],
  );
  assert.ok(dispatcher);
  assert.throws(
    () => createApiAeeWorkerDispatchRuntime(
      fixture.pool, authorization, resolveApproval,
      [{
        workerId: "worker-06",
        team: "security",
        topic: "security.scan.completed",
        requiredCapability: "infra:mutate" as never,
        handler: async () => {},
      }],
    ),
    /worker_route_capability_invalid/,
  );
});
