import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "axyron-model-engine-routes-"));
process.env.DATABASE_PATH = path.join(tmpDir, "routes.sqlite");
process.on("exit", () => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
});
process.env.APP_ENV = "test";
process.env.NODE_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";
process.env.MODEL_ENGINE_CREDENTIALS_KEY = Buffer.alloc(32, 29).toString("base64");
process.env.MODEL_ENGINE_CREDENTIALS_KEY_VERSION = "v1";
process.env.AXYRON_MODEL_ENGINE_ENABLED = "true";
process.env.AXYRON_MODEL_ENGINE_BYOK_ENABLED = "true";
process.env.MODEL_ENGINE_BYOK_PROVIDERS = "openrouter,azure-openai";

const { app } = await import("./app.ts");
const { state } = await import("./lib/state.ts");
const { users } = await import("@axyron/db");
const { eq } = await import("drizzle-orm");

async function withEnv(values: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(values)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function registerUser(label: string) {
  const email = `model-engine-${label}-${randomUUID()}@test.local`;
  const registration = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registration.status, 201);
  const registrationBody = await registration.json();
  state.db.update(users).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, registrationBody.user.id)).run();
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  assert.equal(login.status, 200);
  const body = await login.json();
  return {
    userId: body.user.id as string,
    headers: { authorization: `Bearer ${body.token}`, "content-type": "application/json" },
  };
}

function jsonHeaders(userHeaders: Record<string, string>, idempotencyKey?: string) {
  return {
    ...userHeaders,
    ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
  };
}

function assertNoSecretMaterial(serialized: string, secret: string) {
  assert.equal(serialized.includes(secret), false, "response leaked the secret");
  for (const forbidden of ["ciphertext", "nonce", "authTag", "auth_tag"]) {
    assert.equal(serialized.includes(forbidden), false, `response leaked ${forbidden}`);
  }
}

test("requires authentication before evaluating feature gates", async () => {
  await withEnv({ AXYRON_MODEL_ENGINE_ENABLED: "false" }, async () => {
    const providers = await app.request("/api/model-engine/providers");
    assert.equal(providers.status, 401);
    assert.equal((await providers.json()).error, "unauthorized");

    const credentials = await app.request("/api/model-engine/credentials");
    assert.equal(credentials.status, 401);
  });
});

test("fails closed when the master model engine flag is off", async () => {
  const user = await registerUser("gate-master");
  await withEnv({ AXYRON_MODEL_ENGINE_ENABLED: "false" }, async () => {
    const providers = await app.request("/api/model-engine/providers", { headers: user.headers });
    assert.equal(providers.status, 503);
    assert.equal((await providers.json()).error, "model_engine_disabled");
  });
});

test("fails closed when the BYOK flag is off", async () => {
  const user = await registerUser("gate-byok");
  await withEnv({ AXYRON_MODEL_ENGINE_ENABLED: "true", AXYRON_MODEL_ENGINE_BYOK_ENABLED: "false" }, async () => {
    const credentials = await app.request("/api/model-engine/credentials", { headers: user.headers });
    assert.equal(credentials.status, 503);
    assert.equal((await credentials.json()).error, "byok_disabled");
  });
});

test("lists only allowlisted providers as configured_unverified", async () => {
  const user = await registerUser("providers");
  const response = await app.request("/api/model-engine/providers", { headers: user.headers });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.providers.map((provider: any) => provider.id), ["openrouter", "azure-openai"]);
  for (const provider of body.providers) {
    assert.equal(provider.integrationState, "configured_unverified");
    assert.deepEqual(provider.supportedAccessModes, ["byok"]);
    assert.equal(typeof provider.displayName, "string");
    assert.equal(provider.integrationState === "verified", false);
  }
});

test("validates idempotency, provider allowlist and body shape", async () => {
  const user = await registerUser("validation");
  const base = { providerId: "openrouter", label: "Primary", secret: "sk-test-validation" };

  const missingKey = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify(base),
  });
  assert.equal(missingKey.status, 400);
  assert.equal((await missingKey.json()).error, "invalid_idempotency_key");

  const badKey = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "short"),
    body: JSON.stringify(base),
  });
  assert.equal(badKey.status, 400);
  assert.equal((await badKey.json()).error, "invalid_idempotency_key");

  const badJson = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-validation-json"),
    body: "{not-json",
  });
  assert.equal(badJson.status, 400);
  assert.equal((await badJson.json()).error, "invalid_json");

  const nonObject = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-validation-array"),
    body: JSON.stringify(["openrouter"]),
  });
  assert.equal(nonObject.status, 400);
  assert.equal((await nonObject.json()).error, "invalid_credential_payload");

  const unsupported = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-validation-provider"),
    body: JSON.stringify({ ...base, providerId: "not-allowlisted" }),
  });
  assert.equal(unsupported.status, 400);
  assert.equal((await unsupported.json()).error, "provider_not_supported");

  const badLabel = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-validation-label"),
    body: JSON.stringify({ ...base, label: "" }),
  });
  assert.equal(badLabel.status, 400);
  assert.equal((await badLabel.json()).error, "invalid_credential_label");

  const badSecret = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-validation-secret"),
    body: JSON.stringify({ ...base, secret: "" }),
  });
  assert.equal(badSecret.status, 400);
  assert.equal((await badSecret.json()).error, "invalid_credential_secret");
});

test("creates a credential, replays idempotently and lists safe metadata only", async () => {
  const user = await registerUser("create");
  const secret = "sk-test-openrouter-create-9f3a1c";
  const payload = { providerId: "openrouter", label: "Primary", secret };

  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-create-openrouter-1"),
    body: JSON.stringify(payload),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.ok, true);
  assert.equal(createdBody.idempotentReplay, false);
  assert.equal(createdBody.credential.providerId, "openrouter");
  assert.equal(createdBody.credential.label, "Primary");
  assert.equal(createdBody.credential.status, "active");
  assertNoSecretMaterial(JSON.stringify(createdBody), secret);

  const replay = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-create-openrouter-1"),
    body: JSON.stringify(payload),
  });
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.idempotentReplay, true);
  assert.equal(replayBody.credential.id, createdBody.credential.id);
  assertNoSecretMaterial(JSON.stringify(replayBody), secret);

  const divergent = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-create-openrouter-1"),
    body: JSON.stringify({ ...payload, label: "Secondary" }),
  });
  assert.equal(divergent.status, 409);
  assert.equal((await divergent.json()).error, "idempotency_key_reused_with_different_request");

  const duplicateProvider = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-create-openrouter-2"),
    body: JSON.stringify(payload),
  });
  assert.equal(duplicateProvider.status, 409);
  assert.equal((await duplicateProvider.json()).error, "credential_already_exists_for_provider");

  const active = await app.request("/api/model-engine/credentials", { headers: user.headers });
  assert.equal(active.status, 200);
  const activeBody = await active.json();
  assert.equal(activeBody.credentials.length, 1);
  assert.equal(activeBody.credentials[0].id, createdBody.credential.id);
  assertNoSecretMaterial(JSON.stringify(activeBody), secret);

  const all = await app.request("/api/model-engine/credentials?status=all", { headers: user.headers });
  assert.equal(all.status, 200);
  assert.equal((await all.json()).credentials.length, 1);

  const revoked = await app.request("/api/model-engine/credentials?status=revoked", { headers: user.headers });
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).credentials.length, 0);

  const invalidStatus = await app.request("/api/model-engine/credentials?status=bogus", { headers: user.headers });
  assert.equal(invalidStatus.status, 400);
  assert.equal((await invalidStatus.json()).error, "invalid_credential_status");
});

test("never reveals whether another user's credential exists", async () => {
  const owner = await registerUser("owner");
  const attacker = await registerUser("attacker");

  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(owner.headers, "idem-owner-azure-1"),
    body: JSON.stringify({ providerId: "azure-openai", label: "Owner", secret: "sk-owner-azure-secret" }),
  });
  assert.equal(created.status, 201);
  const credentialId = (await created.json()).credential.id as string;

  const foreignRevoke = await app.request(`/api/model-engine/credentials/${credentialId}/revoke`, {
    method: "POST",
    headers: attacker.headers,
  });
  assert.equal(foreignRevoke.status, 404);
  const foreignRevokeBody = await foreignRevoke.json();
  assert.equal(foreignRevokeBody.error, "credential_not_available");

  const missingRevoke = await app.request(`/api/model-engine/credentials/${randomUUID()}/revoke`, {
    method: "POST",
    headers: attacker.headers,
  });
  assert.equal(missingRevoke.status, 404);
  assert.equal((await missingRevoke.json()).error, "credential_not_available");

  const foreignRotate = await app.request(`/api/model-engine/credentials/${credentialId}/rotate`, {
    method: "POST",
    headers: jsonHeaders(attacker.headers, "idem-attacker-rotate-1"),
    body: JSON.stringify({ secret: "sk-attacker-secret" }),
  });
  assert.equal(foreignRotate.status, 404);
  assert.equal((await foreignRotate.json()).error, "credential_not_available");

  const foreignValidate = await app.request(`/api/model-engine/credentials/${credentialId}/validate`, {
    method: "POST",
    headers: attacker.headers,
  });
  assert.equal(foreignValidate.status, 404);
  assert.equal((await foreignValidate.json()).error, "credential_not_available");

  // The owner's credential is untouched.
  const ownerList = await app.request("/api/model-engine/credentials", { headers: owner.headers });
  const ownerListBody = await ownerList.json();
  assert.equal(ownerListBody.credentials.length, 1);
  assert.equal(ownerListBody.credentials[0].status, "active");
  assert.equal(ownerListBody.credentials[0].lastValidatedAt, null);
});

test("revocation is idempotent", async () => {
  const user = await registerUser("revoke");
  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-revoke-openrouter-1"),
    body: JSON.stringify({ providerId: "openrouter", label: "Revoke", secret: "sk-revoke-secret" }),
  });
  assert.equal(created.status, 201);
  const credentialId = (await created.json()).credential.id as string;

  const first = await app.request(`/api/model-engine/credentials/${credentialId}/revoke`, {
    method: "POST",
    headers: user.headers,
  });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.revokedNow, true);
  assert.equal(firstBody.credential.status, "revoked");
  assertNoSecretMaterial(JSON.stringify(firstBody), "sk-revoke-secret");

  const second = await app.request(`/api/model-engine/credentials/${credentialId}/revoke`, {
    method: "POST",
    headers: user.headers,
  });
  assert.equal(second.status, 200);
  const secondBody = await second.json();
  assert.equal(secondBody.revokedNow, false);
  assert.equal(secondBody.credential.id, credentialId);
  assert.equal(secondBody.credential.status, "revoked");

  const active = await app.request("/api/model-engine/credentials", { headers: user.headers });
  assert.equal((await active.json()).credentials.length, 0);
});

test("replaying a create idempotency key after revocation is a conflict", async () => {
  const user = await registerUser("revoked-replay");
  const secret = "sk-revoked-replay-secret-4a2b";
  const payload = { providerId: "openrouter", label: "Revoked replay", secret };
  const idempotencyKey = "idem-revoked-replay-1";

  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, idempotencyKey),
    body: JSON.stringify(payload),
  });
  assert.equal(created.status, 201);
  const credentialId = (await created.json()).credential.id as string;

  const revoked = await app.request(`/api/model-engine/credentials/${credentialId}/revoke`, {
    method: "POST",
    headers: user.headers,
  });
  assert.equal(revoked.status, 200);
  assert.equal((await revoked.json()).credential.status, "revoked");

  const replay = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, idempotencyKey),
    body: JSON.stringify(payload),
  });
  assert.equal(replay.status, 409);
  const replayBody = await replay.json();
  assert.equal(replayBody.ok, false);
  assert.equal(replayBody.error, "credential_revoked_replay");
  assertNoSecretMaterial(JSON.stringify(replayBody), secret);

  const active = await app.request("/api/model-engine/credentials", { headers: user.headers });
  assert.equal((await active.json()).credentials.length, 0);

  const all = await app.request("/api/model-engine/credentials?status=all", { headers: user.headers });
  const allBody = await all.json();
  assert.equal(allBody.credentials.length, 1);
  assert.equal(allBody.credentials[0].id, credentialId);
  assert.equal(allBody.credentials[0].status, "revoked");
});

test("rotation leaves exactly one active credential and replays idempotently", async () => {
  const user = await registerUser("rotate");
  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-rotate-create-1"),
    body: JSON.stringify({ providerId: "openrouter", label: "Rotate", secret: "sk-rotate-old-secret" }),
  });
  assert.equal(created.status, 201);
  const oldId = (await created.json()).credential.id as string;

  const rotated = await app.request(`/api/model-engine/credentials/${oldId}/rotate`, {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-rotate-run-1"),
    body: JSON.stringify({ secret: "sk-rotate-new-secret" }),
  });
  assert.equal(rotated.status, 200);
  const rotatedBody = await rotated.json();
  assert.equal(rotatedBody.ok, true);
  assert.equal(rotatedBody.idempotentReplay, false);
  assert.equal(rotatedBody.rotatedFrom, oldId);
  assert.notEqual(rotatedBody.credential.id, oldId);
  assert.equal(rotatedBody.credential.status, "active");
  assert.equal(rotatedBody.credential.label, "Rotate");
  assertNoSecretMaterial(JSON.stringify(rotatedBody), "sk-rotate-new-secret");
  assertNoSecretMaterial(JSON.stringify(rotatedBody), "sk-rotate-old-secret");

  const replay = await app.request(`/api/model-engine/credentials/${oldId}/rotate`, {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-rotate-run-1"),
    body: JSON.stringify({ secret: "sk-rotate-new-secret" }),
  });
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.idempotentReplay, true);
  assert.equal(replayBody.credential.id, rotatedBody.credential.id);

  const active = await app.request("/api/model-engine/credentials", { headers: user.headers });
  const activeBody = await active.json();
  assert.equal(activeBody.credentials.length, 1);
  assert.equal(activeBody.credentials[0].id, rotatedBody.credential.id);

  const all = await app.request("/api/model-engine/credentials?status=all", { headers: user.headers });
  const allBody = await all.json();
  const old = allBody.credentials.find((credential: any) => credential.id === oldId);
  assert.equal(old.status, "revoked");
});

test("validate reports validation unavailable without marking the credential", async () => {
  const user = await registerUser("validate");
  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-validate-openrouter-1"),
    body: JSON.stringify({ providerId: "openrouter", label: "Validate", secret: "sk-validate-secret" }),
  });
  assert.equal(created.status, 201);
  const credentialId = (await created.json()).credential.id as string;

  const validate = await app.request(`/api/model-engine/credentials/${credentialId}/validate`, {
    method: "POST",
    headers: user.headers,
  });
  assert.equal(validate.status, 503);
  assert.equal((await validate.json()).error, "credential_validation_unavailable");

  const listed = await app.request("/api/model-engine/credentials", { headers: user.headers });
  const body = await listed.json();
  assert.equal(body.credentials[0].lastValidatedAt, null);
});

test("responses and audit records never contain the credential secret", async () => {
  const user = await registerUser("audit");
  const secret = "sk-audit-trail-secret-7c1d";
  const created = await app.request("/api/model-engine/credentials", {
    method: "POST",
    headers: jsonHeaders(user.headers, "idem-audit-openrouter-1"),
    body: JSON.stringify({ providerId: "openrouter", label: "Audit", secret }),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  const credentialId = createdBody.credential.id as string;
  assertNoSecretMaterial(JSON.stringify(createdBody), secret);

  const listed = await app.request("/api/model-engine/credentials?status=all", { headers: user.headers });
  assertNoSecretMaterial(await listed.text(), secret);

  const rows = state.sqlite.prepare(
    "SELECT action,meta_json FROM audit_log WHERE actor_user_id=? ORDER BY rowid",
  ).all(user.userId) as Array<{ action: string; meta_json: string }>;
  assert.ok(rows.length >= 1);
  for (const row of rows) {
    assert.equal(row.meta_json.includes(secret), false, `audit row ${row.action} leaked the secret`);
  }

  const stored = state.sqlite.prepare(
    "SELECT ciphertext,nonce,auth_tag FROM model_engine_credentials WHERE id=?",
  ).get(credentialId) as { ciphertext: string; nonce: string; auth_tag: string };
  assert.equal(String(stored.ciphertext).includes(secret), false);
  assert.equal(JSON.stringify(stored).includes(secret), false);
});
