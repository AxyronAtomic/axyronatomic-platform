import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const databaseUrl = process.env.TEST_DATABASE_URL;
if (databaseUrl) {
  process.env.DB_DRIVER = "postgres";
  process.env.DATABASE_URL = databaseUrl;
  process.env.APP_ENV = "test";
  process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
}

const { app } = databaseUrl ? await import("./app.ts") : { app: null };
const { initState, closeState, state } = databaseUrl
  ? await import("./lib/state.ts")
  : { initState: async () => {}, closeState: async () => {}, state: null as never };

async function registerAdmin() {
  const email = `aee-pg-${randomUUID()}@test.local`;
  const registrationResponse = await app!.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registrationResponse.status, 201);
  const registration = await registrationResponse.json();
  const verification = await app!.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: registration.emailVerification?.devToken }),
  });
  assert.equal(verification.status, 200);
  const loginResponse = await app!.request("/api/auth/login", {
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

test("AEE PostgreSQL adapter serves core state and reports persistence availability", { skip: !databaseUrl }, async () => {
  await initState();
  const user = await registerAdmin();

  await state.pg.query("UPDATE users SET role = 'admin' WHERE id = $1", [user.userId]);

  const persistence = await app!.request("/api/aee/persistence", { headers: user.headers });
  assert.equal(persistence.status, 200);
  const persistenceBody = await persistence.json();
  assert.equal(persistenceBody.adapter, "postgres");
  assert.equal(persistenceBody.available, true);
  assert.equal(persistenceBody.status, "healthy");
  assert.equal(persistenceBody.reason, "postgres_persistence_query_succeeded");

  const unauthorizedUpdate = await app!.request("/api/aee/core/state", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({ mode: "advisory", policyProfile: "postgres-api-test" }),
  });
  assert.equal(unauthorizedUpdate.status, 400);
  assert.equal((await unauthorizedUpdate.json()).error, "invalid_request");

  const summary = await app!.request("/api/aee/summary", { headers: user.headers });
  assert.equal(summary.status, 200);
  const summaryBody = await summary.json();
  assert.ok(summaryBody.core, "summary should expose the persisted core state");
  assert.equal(summaryBody.realSideEffects, false);

  const actionPayload = { target: "integration-fixture" };
  const authorizationResponse = await app!.request("/api/aee/governance/authorize", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources",
      resource: { type: "aee_research", id: "core" }, payload: actionPayload,
      nonce: `pg-read-${randomUUID()}`, idempotencyKey: `pg-read-idem-${randomUUID()}`,
    }),
  });
  assert.equal(authorizationResponse.status, 200);
  const authorizationBody = await authorizationResponse.json();
  assert.equal(authorizationBody.authorization.executionPermitted, true);

  const action = await app!.request("/api/aee/core/actions", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      engine: "research", action: "inspect_sources", payload: actionPayload,
      authorizationRequestId: authorizationBody.authorization.requestId,
      authorizationNonce: `pg-read-consume-${randomUUID()}`,
    }),
  });
  assert.equal(action.status, 200);
  const actionBody = await action.json();
  assert.equal(actionBody.status, "simulated_local");
  assert.equal(actionBody.overall, "allow");

  const sensitiveAuthorization = await app!.request("/api/aee/governance/authorize", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      engine: "atomic_core", action: "set_mode",
      resource: { type: "aee_core", id: "core" },
      payload: { mode: "advisory", policyProfile: "postgres-api-test" },
      nonce: `pg-mode-${randomUUID()}`, idempotencyKey: `pg-mode-idem-${randomUUID()}`,
    }),
  });
  assert.equal(sensitiveAuthorization.status, 200);
  const sensitiveBody = await sensitiveAuthorization.json();
  assert.equal(sensitiveBody.authorization.executionPermitted, false);
  assert.equal(sensitiveBody.authorization.decision, "approval_required");

  const blockedAction = await app!.request("/api/aee/core/actions", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({ engine: "training", action: "prepare_training_plan", payload: { planOnly: true } }),
  });
  assert.equal(blockedAction.status, 400);
  assert.equal((await blockedAction.json()).error, "invalid_request");
});

after(async () => {
  await closeState();
});
