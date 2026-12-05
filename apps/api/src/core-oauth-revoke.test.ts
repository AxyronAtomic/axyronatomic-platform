import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

process.env.DATABASE_PATH = "/tmp/axyron-core-oauth-revoke-" + randomUUID() + ".sqlite";
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";

const { app } = await import("./app.ts");
const { state } = await import("./lib/state.ts");
const { hashToken, makeToken } = await import("./lib/auth.ts");

async function registerAndLogin() {
  const email = "core-revoke-" + randomUUID() + "@test.local";
  const registration = await app.request("/api/auth/register", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registration.status, 201);
  const registrationBody = await registration.json();
  assert.ok(registrationBody.emailVerification?.devToken);
  const verified = await app.request("/api/auth/verify-email", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: registrationBody.emailVerification.devToken }),
  });
  assert.equal(verified.status, 200);
  const response = await app.request("/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  assert.equal(response.status, 200);
  return response.json();
}

test("Core OAuth revoke invalidates the calling service session and its complete refresh family", async () => {
  const login = await registerAndLogin();
  const session = state.sqlite.prepare("SELECT id FROM sessions WHERE token_hash=? LIMIT 1").get(hashToken(login.token)) as { id: string } | undefined;
  assert.ok(session);
  state.sqlite.prepare("UPDATE sessions SET session_type='core_service' WHERE id=?").run(session.id);
  const familyId = randomUUID();
  const refreshToken = makeToken();
  const now = Date.now();
  state.sqlite.prepare(`INSERT INTO core_service_refresh_tokens (id,family_id,user_id,session_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?,?,?)`)
    .run(randomUUID(), familyId, login.user.id, session.id, hashToken(refreshToken), now + 30 * 86400_000, now);

  const revoked = await app.request("/api/core/oauth/revoke", { method: "POST", headers: { authorization: "Bearer " + login.token } });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { ok: true, revoked: true });
  const tokenRows = state.sqlite.prepare("SELECT revoked_at FROM core_service_refresh_tokens WHERE family_id=?").all(familyId) as Array<{ revoked_at: number | null }>;
  assert.equal(tokenRows.length, 1);
  assert.ok(tokenRows[0].revoked_at);
  const sessionRow = state.sqlite.prepare("SELECT revoked_at FROM sessions WHERE id=?").get(session.id) as { revoked_at: number | null };
  assert.ok(sessionRow.revoked_at);
  const reuse = await app.request("/api/core/session", { headers: { authorization: "Bearer " + login.token } });
  assert.equal(reuse.status, 401);
});

test("Core OAuth revoke rejects a normal user session without a Core refresh family", async () => {
  const login = await registerAndLogin();
  const response = await app.request("/api/core/oauth/revoke", { method: "POST", headers: { authorization: "Bearer " + login.token } });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "core_service_session_required");
  const stillValid = await app.request("/api/auth/me", { headers: { authorization: "Bearer " + login.token } });
  assert.equal(stillValid.status, 200);
});