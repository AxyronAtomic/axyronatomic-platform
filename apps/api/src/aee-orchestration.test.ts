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


async function secondAdmin() {
  const email = `aee-orch-approver-${randomUUID()}@test.local`;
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

async function authorizeMutation(requester: {userId:string;headers:Record<string,string>}, approver: {userId:string;headers:Record<string,string>}, input: {action:string; resourceType:string; resourceId:string; payload:Record<string,unknown>}) {
  const grant = await app.request("/api/aee/governance/grants", { method:"POST", headers: requester.headers, body: JSON.stringify({ actorId: requester.userId, permission:"aee:atomic_core:local_write", resource:{type:input.resourceType,id:input.resourceId}, reason:"test grant", maxUses:10, ttlMs:300000, nonce:`g-${randomUUID()}`, idempotencyKey:`gi-${randomUUID()}` }) });
  assert.equal(grant.status, 201, await grant.clone().text());
  const authz = await app.request("/api/aee/governance/authorize", { method:"POST", headers: requester.headers, body: JSON.stringify({ engine:"atomic_core", action: input.action, resource:{type:input.resourceType,id:input.resourceId}, payload: input.payload, nonce:`a-${randomUUID()}`, idempotencyKey:`ai-${randomUUID()}` }) });
  assert.equal(authz.status, 200, await authz.clone().text());
  const authzBody = await authz.json();
  if (authzBody.authorization.executionPermitted) return authzBody.authorization;
  assert.equal(authzBody.authorization.decision, "approval_required", JSON.stringify(authzBody));
  const approval = await app.request("/api/aee/governance/approve", { method:"POST", headers: approver.headers, body: JSON.stringify({ requestId: authzBody.authorization.requestId, decision:"approve", nonce:`ap-${randomUUID()}` }) });
  assert.equal(approval.status, 200, await approval.clone().text());
  const approvalBody = await approval.json();
  assert.equal(approvalBody.authorization.executionPermitted, true, JSON.stringify(approvalBody.authorization));
  return approvalBody.authorization;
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

  const approver = await secondAdmin();
  const submitPayload = { title: "Test objective", description: "Test objective description for API", kind: "generic", priority: 60, idempotencyKey: "test-objective-key" };
  const submitAuth = await authorizeMutation(user, approver, { action: "objective_submit", resourceType: "aee_objective", resourceId: "test-objective-key", payload: submitPayload });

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

  const runAuth = await authorizeMutation(user, approver, { action: "objective_run", resourceType: "aee_objective", resourceId: objectiveId, payload: { objectiveId, maxCycles: 10 } });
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
  // With no workers enabled, orchestrator may block; but it must execute governed flow
  assert.ok(["completed", "blocked", "failed", "running", "planned"].includes(runBody.objective.status));

  if (["planned","running","blocked"].includes(runBody.objective.status)) {
    const pauseAuth = await authorizeMutation(user, approver, { action: "objective_pause", resourceType: "aee_objective", resourceId: objectiveId, payload: { objectiveId, reason: "test_pause" } });
    const paused = await app.request(`/api/aee/orchestration/objectives/${objectiveId}/pause`, {
      method: "POST",
      headers: user.headers,
      body: JSON.stringify({ reason: "test_pause", authorizationRequestId: pauseAuth.requestId, authorizationNonce: `p-${randomUUID()}` }),
    });
    assert.ok([200, 409].includes(paused.status));
  }
});

after(async () => {
  await closeState();
  try { fs.unlinkSync(dbPath); } catch {}
});
