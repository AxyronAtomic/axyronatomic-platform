import test, { after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aeeMemoryItems, auditLog, aeeEvents, sessions, users } from "@axyron/db";

process.env.APP_ENV = "test";
process.env.DB_DRIVER = "sqlite";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
const dbPath = `/tmp/axyron-governance-api-${randomUUID()}.sqlite`;
process.env.DATABASE_URL = `file:${dbPath}`;
try { fs.unlinkSync(dbPath); } catch {}

const { app } = await import("./app.ts");
const { initState, closeState, state } = await import("./lib/state.ts");

async function registerAdmin() {
  const email = `aee-gov-${randomUUID()}@test.local`;
  const reg = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(reg.status, 201);
  const regBody = await reg.json();
  await app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: regBody.emailVerification?.devToken }),
  });
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  assert.equal(login.status, 200);
  const body = await login.json();
  const userId = body.user.id as string;
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, userId)).run();
  const fresh = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  const freshBody = await fresh.json();
  return {
    userId,
    headers: { authorization: `Bearer ${freshBody.token}`, "content-type": "application/json" },
  };
}

async function secondAdminSession(existingAdminId: string) {
  const email = `aee-gov-approver-${randomUUID()}@test.local`;
  const reg = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  const regBody = await reg.json();
  await app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: regBody.emailVerification?.devToken }),
  });
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  const body = await login.json();
  const userId = body.user.id as string;
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, userId)).run();
  const fresh = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  const freshBody = await fresh.json();
  return {
    userId,
    headers: { authorization: `Bearer ${freshBody.token}`, "content-type": "application/json" },
  };
}

test("governance API enforces grant, human approval, nonce replay, and immutable audit", async () => {
  await initState();
  const requester = await registerAdmin();
  const approver = await secondAdminSession(requester.userId);

  const policies = await app.request("/api/aee/governance/policies", { headers: requester.headers });
  assert.equal(policies.status, 200);
  assert.equal((await policies.json()).ok, true);

  const ungovernedCycleCreate = await app.request("/api/aee/governance/cycles", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({
      idempotencyKey: "cycle-create-unguarded",
      maxSteps: 10,
      maxCost: 10,
      timeoutMs: 60_000,
    }),
  });
  assert.equal(ungovernedCycleCreate.status, 400, "cycle creation must require consumed governance authorization");

  for (const control of ["advance", "pause", "resume", "cancel"]) {
    const ungoverned = await app.request(`/api/aee/governance/cycles/cycle-missing/${control}`, {
      method: "POST",
      headers: requester.headers,
      body: JSON.stringify(control === "advance"
        ? { action: "start_research", stepKey: "unguarded-step" }
        : { reason: "unguarded control" }),
    });
    assert.equal(ungoverned.status, 400, `cycle ${control} must require consumed governance authorization`);
  }

  const grant = await app.request("/api/aee/governance/grants", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({
      actorId: requester.userId,
      permission: "aee:memory:local_write",
      resource: { type: "aee_memory", id: "ns/key" },
      maxUses: 1,
      expiresInMs: 60_000,
      reason: "controlled local write",
      nonce: "grant-nonce-0001",
      idempotencyKey: "grant-idem-0001",
    }),
  });
  assert.equal(grant.status, 200);

  const authorize = await app.request("/api/aee/governance/authorize", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({
      engine: "memory",
      action: "put",
      resource: { type: "aee_memory", id: "ns/key" },
      payload: { namespace: "ns", key: "key", content: { v: 1 } },
      nonce: "request-nonce-0001",
      idempotencyKey: "request-idem-0001",
    }),
  });
  assert.equal(authorize.status, 200);
  const authBody = await authorize.json();
  assert.equal(authBody.authorization.decision, "approval_required");
  assert.equal(authBody.authorization.executionPermitted, false);

  const approve = await app.request("/api/aee/governance/approve", {
    method: "POST",
    headers: approver.headers,
    body: JSON.stringify({ requestId: authBody.authorization.requestId, nonce: "approve-nonce-0001", decision: "approve" }),
  });
  assert.equal(approve.status, 200);
  const approveBody = await approve.json();
  assert.equal(approveBody.authorization.decision, "allow");
  assert.equal(approveBody.authorization.executionPermitted, true);

  const replay = await app.request("/api/aee/governance/approve", {
    method: "POST",
    headers: approver.headers,
    body: JSON.stringify({ requestId: authBody.authorization.requestId, nonce: "approve-nonce-0002", decision: "approve" }),
  });
  assert.equal(replay.status, 200);

  const selfApproveGrant = await app.request("/api/aee/governance/grants", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({
      actorId: requester.userId,
      permission: "aee:research:local_write",
      resource: { type: "aee_research", id: "r1" },
      maxUses: 1,
      expiresInMs: 60_000,
      reason: "self approval test",
      nonce: "grant-nonce-0002",
      idempotencyKey: "grant-idem-0002",
    }),
  });
  assert.equal(selfApproveGrant.status, 200);
  const selfReq = await app.request("/api/aee/governance/authorize", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({
      engine: "research",
      action: "record",
      resource: { type: "aee_research", id: "r1" },
      nonce: "request-nonce-0002",
      idempotencyKey: "request-idem-0002",
    }),
  });
  const selfReqBody = await selfReq.json();
  const selfApprove = await app.request("/api/aee/governance/approve", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({ requestId: selfReqBody.authorization.requestId, nonce: "approve-self-0001", decision: "approve" }),
  });
  assert.equal(selfApprove.status, 403);
  assert.equal((await selfApprove.json()).error, "approval_not_allowed");

  const decisions = await app.request("/api/aee/governance/decisions", { headers: requester.headers });
  assert.equal(decisions.status, 200);
  assert.equal((await decisions.json()).ok, true);
  const chain = await app.request("/api/aee/governance/decisions/verify", { headers: requester.headers });
  assert.equal(chain.status, 200);
  assert.equal((await chain.json()).chain.valid, true);

  const consumed = await app.request("/api/aee/governance/consume", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({ requestId: authBody.authorization.requestId, nonce: "consume-nonce-0001" }),
  });
  assert.equal(consumed.status, 200);
  assert.equal((await consumed.json()).consumed, true);

  const alreadyConsumed = await app.request("/api/aee/governance/consume", {
    method: "POST",
    headers: requester.headers,
    body: JSON.stringify({ requestId: authBody.authorization.requestId, nonce: "consume-nonce-0002" }),
  });
  assert.equal(alreadyConsumed.status, 200);
  const alreadyConsumedBody = await alreadyConsumed.json();
  assert.equal(alreadyConsumedBody.consumed, false);
  assert.equal(alreadyConsumedBody.reason, "already_consumed");
});

test("governance protected routes fail closed when persistence is unavailable", async () => {
  await initState();
  const admin = await registerAdmin();
  await initState();
  try { state.sqlite.close(); } catch {}
  const res = await app.request("/api/aee/governance/decisions", { headers: admin.headers });
  assert.equal(res.status, 503, "authentication must fail closed when its SQLite store is unavailable");
  const body = await res.json() as any;
  assert.equal(body.ok, false);
  assert.equal(body.error, "authentication_store_unavailable");
  assert.match(String(body.requestId || ""), /^[A-Za-z0-9._:-]{8,}/);
});

after(async () => {
  await closeState();
  try { fs.unlinkSync(dbPath); } catch {}
});
