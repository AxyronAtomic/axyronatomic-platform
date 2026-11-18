import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

const dbPath = `/tmp/axyron-aee-contract-api-${randomUUID()}.sqlite`;
process.env.DATABASE_PATH = dbPath;
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";

const { app } = await import("./app.ts");
const { state, closeState } = await import("./lib/state.ts");
const { checkAeePersistence } = await import("./routes/aee-contracts.ts");
const { users } = await import("@axyron/db");
const { eq } = await import("drizzle-orm");

async function registerAndLogin() {
  const email = `aee-contract-${randomUUID()}@test.local`;
  const registrationResponse = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registrationResponse.status, 201);
  const registration = await registrationResponse.json();
  const verificationToken = registration.emailVerification?.devToken;
  assert.ok(verificationToken, "test environment should expose an email verification token");

  const verification = await app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: verificationToken }),
  });
  assert.equal(verification.status, 200);

  const loginResponse = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  assert.equal(loginResponse.status, 200);
  const login = await loginResponse.json();
  return {
    userId: login.user.id as string,
    headers: { authorization: `Bearer ${login.token}`, "content-type": "application/json" },
  };
}

test("AEE persistence health check executes a real read and fails closed", async () => {
  const healthyFactory = {
    withTransaction: async (work: (uow: any) => Promise<unknown>) =>
      work({ coreState: { get: async () => null } }),
  };
  const healthy = await checkAeePersistence(healthyFactory as any, "sqlite");
  assert.equal(healthy.ok, true);
  assert.equal(healthy.available, true);
  assert.equal(healthy.status, "healthy");

  const unavailableFactory = {
    withTransaction: async () => { throw new Error("private database connection details"); },
  };
  const unavailable = await checkAeePersistence(unavailableFactory as any, "postgres");
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.status, "unavailable");
  assert.equal(unavailable.reason, "persistence_health_check_failed");
  assert.equal(JSON.stringify(unavailable).includes("private database connection details"), false);
});

test("AEE contract API enforces authentication, admin access, safe JSON parsing and write access", async () => {
  const unauthenticated = await app.request("/api/aee/summary");
  assert.equal(unauthenticated.status, 401);

  const user = await registerAndLogin();
  const userSummary = await app.request("/api/aee/summary", { headers: user.headers });
  assert.equal(userSummary.status, 403, "ordinary users must not read admin AEE contract data");

  state.db.update(users).set({ role: "admin" }).where(eq(users.id, user.userId)).run();

  const summary = await app.request("/api/aee/summary", { headers: user.headers });
  assert.equal(summary.status, 200);
  const summaryBody = await summary.json();
  assert.ok(summaryBody.core, "summary should expose the persisted core state");
  assert.equal(summaryBody.realSideEffects, false);

  const malformed = await app.request("/api/aee/core/state", {
    method: "POST",
    headers: user.headers,
    body: "{malformed-json",
  });
  assert.equal(malformed.status, 400, "malformed JSON must be rejected as a client error");

  const update = await app.request("/api/aee/core/state", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({ mode: "advisory", policyProfile: "test-profile" }),
  });
  assert.equal(update.status, 400, "contract writes without central authorization must be rejected");
  assert.equal((await update.json()).error, "invalid_request");

  const blockedAction = await app.request("/api/aee/core/actions", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({ engine: "training", action: "real_training", payload: { real: true } }),
  });
  assert.equal(blockedAction.status, 400, "actions without central authorization must be rejected");
  assert.equal((await blockedAction.json()).error, "invalid_request");

  const actionPayload = { sample: true };
  const authorizationResponse = await app.request("/api/aee/governance/authorize", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources",
      resource: { type: "aee_research", id: "core" }, payload: actionPayload,
      nonce: "contract-read-auth-0001", idempotencyKey: "contract-read-auth-idem-0001",
    }),
  });
  assert.equal(authorizationResponse.status, 200);
  const authorizationBody = await authorizationResponse.json();
  assert.equal(authorizationBody.authorization.executionPermitted, true);

  const localAction = await app.request("/api/aee/core/actions", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources", payload: actionPayload,
      authorizationRequestId: authorizationBody.authorization.requestId,
      authorizationNonce: "contract-read-consume-0001",
    }),
  });
  assert.equal(localAction.status, 200);
  const localBody = await localAction.json();
  assert.equal(localBody.status, "simulated_local");
  assert.equal(localBody.overall, "allow");

  const replayedAction = await app.request("/api/aee/core/actions", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources", payload: actionPayload,
      authorizationRequestId: authorizationBody.authorization.requestId,
      authorizationNonce: "contract-read-consume-0002",
    }),
  });
  assert.equal(replayedAction.status, 409, "consumed authorization must not execute twice");

  const disable = await app.request("/api/aee/core/state", {
    method: "POST", headers: user.headers, body: JSON.stringify({ mode: "disabled" }),
  });
  assert.equal(disable.status, 400, "sensitive state changes require central grant and approvals");
  const disabledAction = await app.request("/api/aee/core/actions", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({ engine: "research", action: "inspect_sources" }),
  });
  assert.equal(disabledAction.status, 400);

  const persistence = await app.request("/api/aee/persistence", { headers: user.headers });
  assert.equal(persistence.status, 200);
  const persistenceBody = await persistence.json();
  assert.equal(persistenceBody.adapter, "sqlite");
  assert.equal(persistenceBody.available, true);
  assert.equal(persistenceBody.status, "healthy");
  assert.equal(persistenceBody.reason, "sqlite_persistence_query_succeeded");

  const engines = await app.request("/api/aee/engines", { headers: user.headers });
  assert.equal(engines.status, 200);
  const enginesBody = await engines.json();
  assert.equal(enginesBody.ok, true);
  assert.equal(enginesBody.count, 10);

  const workers = await app.request("/api/aee/workers/catalog", { headers: user.headers });
  assert.equal(workers.status, 200);
  const workersBody = await workers.json();
  assert.equal(workersBody.ok, true);
  assert.equal(workersBody.count, 30);
  assert.equal(workersBody.teamCount, 10);

  const runtimeWorkersEmpty = await app.request("/api/aee/workers", { headers: user.headers });
  assert.equal(runtimeWorkersEmpty.status, 200);
  const runtimeWorkersEmptyBody = await runtimeWorkersEmpty.json();
  assert.equal(runtimeWorkersEmptyBody.ok, true);
  assert.equal(runtimeWorkersEmptyBody.count, 0);

  const queue = (await import("@axyron/db")).createSqliteAeeWorkerQueue(state.sqlite);
  const definition = workersBody.workers[0];
  queue.registerWorker(definition, "registered", new Date("2030-01-01T00:00:00.000Z"));
  const runtimeWorkers = await app.request("/api/aee/workers?limit=10", { headers: user.headers });
  assert.equal(runtimeWorkers.status, 200);
  const runtimeWorkersBody = await runtimeWorkers.json();
  assert.equal(runtimeWorkersBody.ok, true);
  assert.equal(runtimeWorkersBody.count, 1);
  assert.equal(runtimeWorkersBody.workers[0].id, definition.id);
  assert.equal(runtimeWorkersBody.workers[0].status, "registered");

  const tasksEmpty = await app.request("/api/aee/workers/tasks", { headers: user.headers });
  assert.equal(tasksEmpty.status, 200);
  const tasksEmptyBody = await tasksEmpty.json();
  assert.equal(tasksEmptyBody.ok, true);
  assert.equal(tasksEmptyBody.count, 0);

  const badTaskStatus = await app.request("/api/aee/workers/tasks?status=bogus", { headers: user.headers });
  assert.equal(badTaskStatus.status, 400);

  const missingTask = await app.request("/api/aee/workers/tasks/task-missing", { headers: user.headers });
  assert.equal(missingTask.status, 404);
});

test("AEE contract authorization is compensated when the protected core transaction rolls back", async () => {
  const user = await registerAndLogin();
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, user.userId)).run();

  const initial = await app.request("/api/aee/summary", { headers: user.headers });
  assert.equal(initial.status, 200);

  state.sqlite.prepare("UPDATE aee_core_state SET mode='disabled' WHERE id='axyron-aee-core'").run();
  const payload = { rollback: true };
  const authz = await app.request("/api/aee/governance/authorize", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources",
      resource: { type: "aee_research", id: "core" }, payload,
      nonce: "rollback-auth-nonce-0001", idempotencyKey: "rollback-auth-idem-0001",
    }),
  });
  assert.equal(authz.status, 200, await authz.clone().text());
  const requestId = (await authz.json()).authorization.requestId as string;

  const failed = await app.request("/api/aee/core/actions", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources", payload,
      authorizationRequestId: requestId, authorizationNonce: "rollback-consume-0001",
    }),
  });
  assert.equal(failed.status, 409);
  assert.equal((await failed.json()).error, "aee_core_disabled");

  state.sqlite.prepare("UPDATE aee_core_state SET mode='guarded' WHERE id='axyron-aee-core'").run();
  const retried = await app.request("/api/aee/core/actions", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources", payload,
      authorizationRequestId: requestId, authorizationNonce: "rollback-consume-0002",
    }),
  });
  assert.equal(retried.status, 200, await retried.clone().text());
  assert.equal((await retried.json()).overall, "allow");
});

test("AEE worker runtime observability endpoints require admin access", async () => {
  const user = await registerAndLogin();
  const runtimeWorkers = await app.request("/api/aee/workers", { headers: user.headers });
  assert.equal(runtimeWorkers.status, 403);
  const runtimeTasks = await app.request("/api/aee/workers/tasks", { headers: user.headers });
  assert.equal(runtimeTasks.status, 403);
  const runtimeTask = await app.request("/api/aee/workers/tasks/some-task", { headers: user.headers });
  assert.equal(runtimeTask.status, 403);
});


after(async () => {
  await closeState();
  try { fs.unlinkSync(dbPath); } catch {}
});
