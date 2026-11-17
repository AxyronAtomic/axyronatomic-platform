import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";

const dbPath = `/tmp/axyron-aee-orch-api-${randomUUID()}.sqlite`;
process.env.DATABASE_PATH = dbPath;
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";

const { app } = await import("./app.ts");
const { state, closeState } = await import("./lib/state.ts");
const { users } = await import("@axyron/db");
const { eq } = await import("drizzle-orm");


async function adminUser(label = "approver") {
  const email = `aee-orch-${label}-${randomUUID()}@test.local`;
  const reg = await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) });
  const regBody = await reg.json();
  await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: regBody.emailVerification.devToken }) });
  const login = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  const body = await login.json();
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, body.user.id)).run();
  const fresh = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  const freshBody = await fresh.json();
  return { userId: freshBody.user.id as string, headers: { authorization: `Bearer ${freshBody.token}`, "content-type": "application/json" } };
}

async function authorizeMutation(requester: {userId:string;headers:Record<string,string>}, approvers: {userId:string;headers:Record<string,string>}[], input: {action:string; resourceType:string; resourceId:string; payload:Record<string,unknown>; permission?:string}) {
  const authorize = async () => {
    const authz = await app.request("/api/aee/governance/authorize", { method:"POST", headers: requester.headers, body: JSON.stringify({ engine:"atomic_core", action: input.action, resource:{type:input.resourceType,id:input.resourceId}, payload: input.payload, nonce:`a-${randomUUID()}`, idempotencyKey:`ai-${randomUUID()}` }) });
    assert.equal(authz.status, 200, await authz.clone().text());
    return (await authz.json()).authorization;
  };
  let authorization = await authorize();
  if (authorization.reason === "scoped_temporary_grant_required") {
    const grant = await app.request("/api/aee/governance/grants", { method:"POST", headers: requester.headers, body: JSON.stringify({ actorId: requester.userId, permission: input.permission || "aee:atomic_core:local_write", resource:{type:input.resourceType,id:input.resourceId}, reason:"orchestration test grant", maxUses:40, expiresInMs:300000, nonce:`g-${randomUUID()}`, idempotencyKey:`gi-${randomUUID()}` }) });
    assert.equal(grant.status, 200, await grant.clone().text());
    authorization = await authorize();
  }
  if (authorization.executionPermitted) return authorization;
  assert.equal(authorization.decision, "approval_required", JSON.stringify(authorization));
  for (const approver of approvers) {
    if (authorization.executionPermitted) break;
    if (authorization.approvalsReceived >= authorization.approvalsRequired) break;
    const approval = await app.request("/api/aee/governance/approve", { method:"POST", headers: approver.headers, body: JSON.stringify({ requestId: authorization.requestId, decision:"approve", nonce:`ap-${randomUUID()}` }) });
    assert.equal(approval.status, 200, await approval.clone().text());
    authorization = (await approval.json()).authorization;
  }
  assert.equal(authorization.executionPermitted, true, JSON.stringify(authorization));
  return authorization;
}

async function registerAndLogin() {
  const email = `aee-orch-${randomUUID()}@test.local`;
  const registrationResponse = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registrationResponse.status, 201);
  const registration = await registrationResponse.json();
  const verificationToken = registration.emailVerification?.devToken;
  assert.ok(verificationToken);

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

test("AEE orchestration API enforces auth/admin and supports governed objective flow", async () => {
  const unauthenticated = await app.request("/api/aee/orchestration/objectives");
  assert.equal(unauthenticated.status, 401);

  const user = await registerAndLogin();
  const forbidden = await app.request("/api/aee/orchestration/objectives", { headers: user.headers });
  assert.equal(forbidden.status, 403);

  state.db.update(users).set({ role: "admin" }).where(eq(users.id, user.userId)).run();

  const empty = await app.request("/api/aee/orchestration/objectives", { headers: user.headers });
  assert.equal(empty.status, 200);
  const emptyBody = await empty.json();
  assert.equal(emptyBody.ok, true);
  assert.equal(Array.isArray(emptyBody.objectives), true);

  const malformed = await app.request("/api/aee/orchestration/objectives", {
    method: "POST",
    headers: user.headers,
    body: "{bad",
  });
  assert.equal(malformed.status, 400);

  const missingAuth = await app.request("/api/aee/orchestration/objectives", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      title: "Test objective",
      description: "Test objective description for API",
      kind: "generic",
      idempotencyKey: `idem-${randomUUID()}`,
    }),
  });
  assert.equal(missingAuth.status, 400, "requires central authorization envelope");

  const approver1 = await adminUser("approver-1");
  const approver2 = await adminUser("approver-2");
  const approvers = [approver1, approver2];
  const submitPayload = { title: "Test objective", description: "Test objective description for API", kind: "generic", priority: 60, idempotencyKey: "test-objective-key" };
  const submitAuth = await authorizeMutation(user, approvers, { action: "objective_submit", resourceType: "aee_objective", resourceId: "test-objective-key", payload: submitPayload });

  const created = await app.request("/api/aee/orchestration/objectives", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      title: "Test objective",
      description: "Test objective description for API",
      kind: "generic",
      priority: 60,
      maxCycles: 10,
      metadata: { constraints: ["no_side_effects"] },
      idempotencyKey: "test-objective-key",
      authorizationRequestId: submitAuth.requestId,
      authorizationNonce: `orch-submit-consume-${randomUUID()}`,
    }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const createdBody = await created.json();
  assert.equal(createdBody.ok, true);
  assert.ok(createdBody.snapshot?.objective?.id);
  const objectiveId = createdBody.snapshot.objective.id as string;

  const listed = await app.request("/api/aee/orchestration/objectives", { headers: user.headers });
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();
  assert.ok(listedBody.objectives.some((o: any) => o.id === objectiveId));

  const got = await app.request(`/api/aee/orchestration/objectives/${objectiveId}`, { headers: user.headers });
  assert.equal(got.status, 200);
  const gotBody = await got.json();
  assert.equal(gotBody.snapshot.objective.id, objectiveId);
  assert.equal(gotBody.snapshot.objective.status, "planned");

  // run requires auth
  const runMissingAuth = await app.request(`/api/aee/orchestration/objectives/${objectiveId}/run`, {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({}),
  });
  assert.equal(runMissingAuth.status, 400);

  // Install catalog and enable workers required for deterministic generic plan via governed transitions.
  const installRunAuth = await authorizeMutation(user, approvers, { action: "objective_run", resourceType: "aee_objective", resourceId: objectiveId, payload: { objectiveId, maxCycles: 1 } });
  await app.request(`/api/aee/orchestration/objectives/${objectiveId}/run`, { method: "POST", headers: user.headers, body: JSON.stringify({ maxCycles: 1, authorizationRequestId: installRunAuth.requestId, authorizationNonce: `orch-install-${randomUUID()}` }) });
  for (const workerId of ["worker-01", "worker-08", "worker-21", "worker-30"]) {
    const trAuth = await authorizeMutation(user, approvers, { action: "worker_enable", resourceType: "aee_worker", resourceId: workerId, payload: { workerId, expected: "registered", next: "enabled" }, permission: "aee:atomic_core:sensitive" });
    const tr = await app.request(`/api/aee/orchestration/workers/${workerId}/transition`, { method: "POST", headers: user.headers, body: JSON.stringify({ expected: "registered", next: "enabled", authorizationRequestId: trAuth.requestId, authorizationNonce: `wtr-${randomUUID()}` }) });
    assert.equal(tr.status, 200, await tr.clone().text());
  }

  const runAuth = await authorizeMutation(user, approvers, { action: "objective_run", resourceType: "aee_objective", resourceId: objectiveId, payload: { objectiveId, maxCycles: 10 } });
  const run = await app.request(`/api/aee/orchestration/objectives/${objectiveId}/run`, {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      maxCycles: 10,
      authorizationRequestId: runAuth.requestId,
      authorizationNonce: `orch-run-consume-${randomUUID()}`,
    }),
  });
  assert.equal(run.status, 200, await run.clone().text());
  const runBody = await run.json();
  assert.equal(runBody.ok, true);
  assert.equal(runBody.objective.status, "completed", JSON.stringify(runBody.snapshot?.progress));
  assert.equal(runBody.snapshot.progress.percent, 100);
  assert.ok(runBody.snapshot.tasks.every((t: any) => t.status === "completed" && t.resultHash));
  assert.ok(runBody.snapshot.events.some((e: any) => e.kind === "task.completed"));
  assert.ok(runBody.snapshot.decisions.some((d: any) => d.kind === "objective_completed" || d.kind === "objective_planned"));

  const health = await app.request("/api/aee/orchestration/health", { headers: user.headers });
  assert.equal(health.status, 200);
  assert.ok(["ok", "degraded"].includes((await health.json()).health.status));

  const metrics = await app.request("/api/aee/orchestration/metrics", { headers: user.headers });
  assert.equal(metrics.status, 200);
  assert.equal((await metrics.json()).metrics.workers, 30);

  const messageAuth = await authorizeMutation(user, approvers, { action: "worker_message_send", resourceType: "aee_objective", resourceId: objectiveId, payload: { fromWorkerId: "worker-01", toWorkerId: "worker-02", toTeam: null, kind: "status" } });
  const sentMessage = await app.request(`/api/aee/orchestration/objectives/${objectiveId}/messages`, {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({ fromWorkerId: "worker-01", toWorkerId: "worker-02", kind: "status", idempotencyKey: `api-message-${randomUUID()}`, payload: { note: "api persisted" }, authorizationRequestId: messageAuth.requestId, authorizationNonce: `msg-${randomUUID()}` }),
  });
  assert.equal(sentMessage.status, 201, await sentMessage.clone().text());
  const listedMessages = await app.request(`/api/aee/orchestration/objectives/${objectiveId}/messages`, { headers: user.headers });
  assert.equal(listedMessages.status, 200);
  const listedMessagesBody = await listedMessages.json();
  assert.equal(listedMessagesBody.count, 1);
  assert.equal(listedMessagesBody.messages[0].payload.note, "api persisted");

  const superviseAuth = await authorizeMutation(user, approvers, { action: "objective_supervise", resourceType: "aee_orchestration", resourceId: "supervisor", payload: {} });
  const supervised = await app.request("/api/aee/orchestration/supervise", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({ authorizationRequestId: superviseAuth.requestId, authorizationNonce: `sup-${randomUUID()}` }),
  });
  assert.equal(supervised.status, 200, await supervised.clone().text());

  // objective is completed; pause must be rejected as terminal
  const pauseAuth = await authorizeMutation(user, approvers, { action: "objective_pause", resourceType: "aee_objective", resourceId: objectiveId, payload: { objectiveId, reason: "test_pause" } });
  const paused = await app.request(`/api/aee/orchestration/objectives/${objectiveId}/pause`, {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({ reason: "test_pause", authorizationRequestId: pauseAuth.requestId, authorizationNonce: `p-${randomUUID()}` }),
  });
  assert.ok([409, 503].includes(paused.status));
});

after(async () => {
  await closeState();
  try { fs.unlinkSync(dbPath); } catch {}
});
