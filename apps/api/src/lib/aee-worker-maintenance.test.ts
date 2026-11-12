import test from "node:test";
import assert from "node:assert/strict";
import type { AuthorizationService } from "@axyron/aee";
import { transitionApiAeeWorkerStatus } from "./aee-worker-maintenance.ts";

function fakePool(options: { failUpdate?: boolean } = {}) {
  const statements: string[] = [];
  const client = {
    async query(sql: string) {
      statements.push(sql);
      if (sql.startsWith("SELECT * FROM aee_auth_requests")) return { rows: [], rowCount: 0 };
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
