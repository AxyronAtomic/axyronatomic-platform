import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-api-security-${randomUUID()}.sqlite`;
process.env.APP_ENV = "test";
process.env.NODE_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";
process.env.QVPAY_APP_SECRET = "test-webhook-secret";
process.env.QVPAY_WEBHOOK_SECRET = "test-webhook-secret";
process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";

const { app } = await import("./app.ts");
const { state } = await import("./lib/state.ts");
const { users } = await import("@axyron/db");
const { eq } = await import("drizzle-orm");
const { verifyQvaPayWebhookSignature } = await import("./routes/webhooks.ts");

test("API security headers are enforced on application responses", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousCors = process.env.CORS_ORIGIN;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "test";
  process.env.CORS_ORIGIN = "https://axyronatomic.com";
  process.env.TRUST_PROXY_HEADERS = "true";
  try {
    const official = await app.request("/api/health", {
      headers: { origin: "https://axyronatomic.com", "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(official.status, 200);
    assert.equal(official.headers.get("x-content-type-options"), "nosniff");
    assert.equal(official.headers.get("x-frame-options"), "DENY");
    assert.equal(official.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");

  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousCors === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = previousCors;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("production CORS rejects untrusted browser origins", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousCors = process.env.CORS_ORIGIN;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "production";
  process.env.CORS_ORIGIN = "https://axyronatomic.com";
  process.env.TRUST_PROXY_HEADERS = "true";
  try {
    const allowed = await app.request("/api/health", {
      headers: { origin: "https://axyronatomic.com" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://axyronatomic.com");

    const hostile = await app.request("/api/health", {
      headers: { origin: "https://evil.example" },
    });
    assert.equal(hostile.status, 200);
    assert.equal(hostile.headers.get("access-control-allow-origin"), null);
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousCors === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = previousCors;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("production rate limiting fails closed when trusted client identity is unavailable", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "production";
  delete process.env.TRUST_PROXY_HEADERS;
  try {
    const response = await app.request("/api/health");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "rate_limit_client_identity_unavailable");
    assert.equal(response.headers.get("retry-after"), "30");
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("API body-size guard rejects oversized requests before route handling", async () => {
  const response = await app.request("/api/health", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": "1000001" },
    body: "{}",
  });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "payload_too_large");
});

test("QvaPay webhook verification rejects stale timestamps and accepts only the documented signature", () => {
  const raw = JSON.stringify({ transaction_uuid: "tx-1", remote_id: "invoice-1", status: "paid", amount: 10 });
  const now = Math.floor(Date.now() / 1000);
  const signature = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");

  assert.equal(
    verifyQvaPayWebhookSignature(
      "test-webhook-secret",
      raw,
      new Headers({ "x-qvapay-signature": signature, "x-qvapay-timestamp": String(now) }),
    ),
    true,
  );

  assert.equal(
    verifyQvaPayWebhookSignature(
      "test-webhook-secret",
      raw,
      new Headers({ "x-qvapay-signature": signature, "x-qvapay-timestamp": String(now - 301) }),
    ),
    false,
  );

  assert.equal(
    verifyQvaPayWebhookSignature(
      "test-webhook-secret",
      raw,
      new Headers({ "x-qvapay-signature": "sha256=deadbeef", "x-qvapay-timestamp": String(now) }),
    ),
    false,
  );
});

async function registerSecurityTestUser(label: string) {
  const email = `security-${label}-${randomUUID()}@test.local`;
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
    email,
    headers: { authorization: `Bearer ${body.token}`, "content-type": "application/json" },
  };
}

test("authenticated non-admin cannot access admin-only readiness", async () => {
  const user = await registerSecurityTestUser("rbac");
  const response = await app.request("/api/system/readiness", { headers: user.headers });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "forbidden");
});

test("chat conversation access is isolated by authenticated user", async () => {
  const owner = await registerSecurityTestUser("owner");
  const attacker = await registerSecurityTestUser("attacker");

  const created = await app.request("/api/chat/conversations", {
    method: "POST",
    headers: owner.headers,
    body: JSON.stringify({ title: "Private conversation" }),
  });
  assert.equal(created.status, 201);
  const conversationId = (await created.json()).conversation.id as string;

  const crossUserRead = await app.request(`/api/chat/conversations/${conversationId}/messages`, {
    headers: attacker.headers,
  });
  assert.equal(crossUserRead.status, 404);
  assert.equal((await crossUserRead.json()).error, "not_found");

  const crossUserWrite = await app.request(`/api/chat/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: attacker.headers,
    body: JSON.stringify({ content: "attempted cross-user write" }),
  });
  assert.equal(crossUserWrite.status, 404);
  assert.equal((await crossUserWrite.json()).error, "not_found");

  const attackerConversations = await app.request("/api/chat/conversations", {
    headers: attacker.headers,
  });
  assert.equal(attackerConversations.status, 200);
  const listedIds = ((await attackerConversations.json()).conversations ?? []).map((row: any) => row.id);
  assert.equal(listedIds.includes(conversationId), false);
});


test("password reset is single-use and revokes all existing sessions", async () => {
  const user = await registerSecurityTestUser("password-reset");
  const resetRequest = await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email }),
  });
  assert.equal(resetRequest.status, 200);
  const resetBody = await resetRequest.json();
  assert.ok(resetBody.devToken, "test environment must expose a reset token for deterministic security regression");

  const reset = await app.request("/api/auth/password-reset/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: resetBody.devToken, password: "new-password-123" }),
  });
  assert.equal(reset.status, 200);

  const replay = await app.request("/api/auth/password-reset/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: resetBody.devToken, password: "another-password-123" }),
  });
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).error, "invalid_or_expired");

  const oldSession = await app.request("/api/auth/me", { headers: user.headers });
  assert.equal(oldSession.status, 401);

  const newLogin = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email, password: "new-password-123" }),
  });
  assert.equal(newLogin.status, 200);
});

test("OAuth callback rejects forged or missing state before exchanging a provider code", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousGoogleId = process.env.GOOGLE_CLIENT_ID;
  const previousGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
  process.env.APP_ENV = "test";
  process.env.GOOGLE_CLIENT_ID = "test-google-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
  try {
    const start = await app.request("/api/auth/oauth/google?mode=login", { redirect: "manual" as any });
    assert.equal(start.status, 302);
    const cookie = start.headers.get("set-cookie");
    assert.ok(cookie?.includes("axyron_oauth_google="));

    const forged = await app.request("/api/auth/oauth/google/callback?state=forged&code=fake", {
      headers: { cookie: cookie!.split(";")[0] },
    });
    assert.equal(forged.status, 302);
    assert.match(forged.headers.get("location") || "", /invalid_oauth_state/);

    const missing = await app.request("/api/auth/oauth/google/callback?code=fake", {
      headers: { cookie: cookie!.split(";")[0] },
    });
    assert.equal(missing.status, 302);
    assert.match(missing.headers.get("location") || "", /invalid_oauth_state/);
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousGoogleId === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = previousGoogleId;
    if (previousGoogleSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET; else process.env.GOOGLE_CLIENT_SECRET = previousGoogleSecret;
  }
});

test("password reset request does not disclose whether an account exists", async () => {
  const known = await registerSecurityTestUser("reset-enumeration");

  const existing = await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: known.email }),
  });
  const unknown = await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "does-not-exist-" + randomUUID() + "@test.local" }),
  });
  assert.equal(existing.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await unknown.json(), { ok: true });
  const existingBody = await existing.json();
  assert.deepEqual(Object.keys(existingBody).sort(), ["devToken", "ok"]);
  assert.equal(existingBody.ok, true);
  assert.equal(typeof existingBody.devToken, "string");
});ort test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-api-security-${randomUUID()}.sqlite`;
process.env.APP_ENV = "test";
process.env.NODE_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "false";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";
process.env.QVPAY_APP_SECRET = "test-webhook-secret";
process.env.QVPAY_WEBHOOK_SECRET = "test-webhook-secret";
process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";

const { app } = await import("./app.ts");
const { verifyQvaPayWebhookSignature } = await import("./routes/webhooks.ts");

test("API security headers are enforced on application responses", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousCors = process.env.CORS_ORIGIN;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "test";
  process.env.CORS_ORIGIN = "https://axyronatomic.com";
  process.env.TRUST_PROXY_HEADERS = "true";
  try {
    const official = await app.request("/api/health", {
      headers: { origin: "https://axyronatomic.com", "x-forwarded-for": "203.0.113.10" },
    });
    assert.equal(official.status, 200);
    assert.equal(official.headers.get("x-content-type-options"), "nosniff");
    assert.equal(official.headers.get("x-frame-options"), "DENY");
    assert.equal(official.headers.get("strict-transport-security"), "max-age=31536000; includeSubDomains");

  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousCors === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = previousCors;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("production CORS rejects untrusted browser origins", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousCors = process.env.CORS_ORIGIN;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "production";
  process.env.CORS_ORIGIN = "https://axyronatomic.com";
  process.env.TRUST_PROXY_HEADERS = "true";
  try {
    const allowed = await app.request("/api/health", {
      headers: { origin: "https://axyronatomic.com" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get("access-control-allow-origin"), "https://axyronatomic.com");

    const hostile = await app.request("/api/health", {
      headers: { origin: "https://evil.example" },
    });
    assert.equal(hostile.status, 200);
    assert.equal(hostile.headers.get("access-control-allow-origin"), null);
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousCors === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = previousCors;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("production rate limiting fails closed when trusted client identity is unavailable", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.APP_ENV = "production";
  delete process.env.TRUST_PROXY_HEADERS;
  try {
    const response = await app.request("/api/health");
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "rate_limit_client_identity_unavailable");
    assert.equal(response.headers.get("retry-after"), "30");
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS; else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("API body-size guard rejects oversized requests before route handling", async () => {
  const response = await app.request("/api/health", {
    method: "POST",
    headers: { "content-type": "application/json", "content-length": "1000001" },
    body: "{}",
  });
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, "payload_too_large");
});

test("QvaPay webhook verification rejects stale timestamps and accepts only the documented signature", () => {
  const raw = JSON.stringify({ transaction_uuid: "tx-1", remote_id: "invoice-1", status: "paid", amount: 10 });
  const now = Math.floor(Date.now() / 1000);
  const signature = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");

  assert.equal(
    verifyQvaPayWebhookSignature(
      "test-webhook-secret",
      raw,
      new Headers({ "x-qvapay-signature": signature, "x-qvapay-timestamp": String(now) }),
    ),
    true,
  );

  assert.equal(
    verifyQvaPayWebhookSignature(
      "test-webhook-secret",
      raw,
      new Headers({ "x-qvapay-signature": signature, "x-qvapay-timestamp": String(now - 301) }),
    ),
    false,
  );

  assert.equal(
    verifyQvaPayWebhookSignature(
      "test-webhook-secret",
      raw,
      new Headers({ "x-qvapay-signature": "sha256=deadbeef", "x-qvapay-timestamp": String(now) }),
    ),
    false,
  );
});

async function registerSecurityTestUser(label: string) {
  const email = `security-${label}-${randomUUID()}@test.local`;
  const registration = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registration.status, 201);
  const registrationBody = await registration.json();
  const verification = await app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: registrationBody.emailVerification?.devToken }),
  });
  assert.equal(verification.status, 200);
  const login = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  });
  assert.equal(login.status, 200);
  const body = await login.json();
  return {
    userId: body.user.id as string,
    email,
    headers: { authorization: `Bearer ${body.token}`, "content-type": "application/json" },
  };
}

test("authenticated non-admin cannot access admin-only readiness", async () => {
  const user = await registerSecurityTestUser("rbac");
  const response = await app.request("/api/system/readiness", { headers: user.headers });
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, "forbidden");
});

test("chat conversation access is isolated by authenticated user", async () => {
  const owner = await registerSecurityTestUser("owner");
  const attacker = await registerSecurityTestUser("attacker");

  const created = await app.request("/api/chat/conversations", {
    method: "POST",
    headers: owner.headers,
    body: JSON.stringify({ title: "Private conversation" }),
  });
  assert.equal(created.status, 201);
  const conversationId = (await created.json()).conversation.id as string;

  const crossUserRead = await app.request(`/api/chat/conversations/${conversationId}/messages`, {
    headers: attacker.headers,
  });
  assert.equal(crossUserRead.status, 404);
  assert.equal((await crossUserRead.json()).error, "not_found");

  const crossUserWrite = await app.request(`/api/chat/conversations/${conversationId}/messages`, {
    method: "POST",
    headers: attacker.headers,
    body: JSON.stringify({ content: "attempted cross-user write" }),
  });
  assert.equal(crossUserWrite.status, 404);
  assert.equal((await crossUserWrite.json()).error, "not_found");

  const attackerConversations = await app.request("/api/chat/conversations", {
    headers: attacker.headers,
  });
  assert.equal(attackerConversations.status, 200);
  const listedIds = ((await attackerConversations.json()).conversations ?? []).map((row: any) => row.id);
  assert.equal(listedIds.includes(conversationId), false);
});


test("password reset is single-use and revokes all existing sessions", async () => {
  const user = await registerSecurityTestUser("password-reset");
  const resetRequest = await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email }),
  });
  assert.equal(resetRequest.status, 200);
  const resetBody = await resetRequest.json();
  assert.ok(resetBody.devToken, "test environment must expose a reset token for deterministic security regression");

  const reset = await app.request("/api/auth/password-reset/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: resetBody.devToken, password: "new-password-123" }),
  });
  assert.equal(reset.status, 200);

  const replay = await app.request("/api/auth/password-reset/confirm", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: resetBody.devToken, password: "another-password-123" }),
  });
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).error, "invalid_or_expired");

  const oldSession = await app.request("/api/auth/me", { headers: user.headers });
  assert.equal(oldSession.status, 401);

  const newLogin = await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: user.email, password: "new-password-123" }),
  });
  assert.equal(newLogin.status, 200);
});

test("OAuth callback rejects forged or missing state before exchanging a provider code", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousGoogleId = process.env.GOOGLE_CLIENT_ID;
  const previousGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
  process.env.APP_ENV = "test";
  process.env.GOOGLE_CLIENT_ID = "test-google-client";
  process.env.GOOGLE_CLIENT_SECRET = "test-google-secret";
  try {
    const start = await app.request("/api/auth/oauth/google?mode=login", { redirect: "manual" as any });
    assert.equal(start.status, 302);
    const cookie = start.headers.get("set-cookie");
    assert.ok(cookie?.includes("axyron_oauth_google="));

    const forged = await app.request("/api/auth/oauth/google/callback?state=forged&code=fake", {
      headers: { cookie: cookie!.split(";")[0] },
    });
    assert.equal(forged.status, 302);
    assert.match(forged.headers.get("location") || "", /invalid_oauth_state/);

    const missing = await app.request("/api/auth/oauth/google/callback?code=fake", {
      headers: { cookie: cookie!.split(";")[0] },
    });
    assert.equal(missing.status, 302);
    assert.match(missing.headers.get("location") || "", /invalid_oauth_state/);
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousGoogleId === undefined) delete process.env.GOOGLE_CLIENT_ID; else process.env.GOOGLE_CLIENT_ID = previousGoogleId;
    if (previousGoogleSecret === undefined) delete process.env.GOOGLE_CLIENT_SECRET; else process.env.GOOGLE_CLIENT_SECRET = previousGoogleSecret;
  }
});

test("password reset request does not disclose whether an account exists", async () => {
  const known = await registerSecurityTestUser("reset-enumeration");
  const me = await app.request("/api/auth/me", { headers: known.headers });
  assert.equal(me.status, 200);
  const email = (await me.json()).user.email;

  const existing = await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const unknown = await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "does-not-exist-" + randomUUID() + "@test.local" }),
  });
  assert.equal(existing.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(await existing.json(), { ok: true, devToken: (await app.request("/api/auth/password-reset/request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email }),
  }).then(r => r.json())).devToken });
  assert.deepEqual(await unknown.json(), { ok: true });
});


test("session management cannot revoke another user's session", async () => {
  const owner = await registerSecurityTestUser("session-owner");
  const attacker = await registerSecurityTestUser("session-attacker");

  const ownerSessions = await app.request("/api/auth/sessions", { headers: owner.headers });
  assert.equal(ownerSessions.status, 200);
  const ownerSessionId = (await ownerSessions.json()).sessions?.[0]?.id;
  assert.ok(ownerSessionId);

  const attackerSessions = await app.request("/api/auth/sessions", { headers: attacker.headers });
  assert.equal(attackerSessions.status, 200);
  const attackerSessionIds = ((await attackerSessions.json()).sessions ?? []).map((row: any) => row.id);
  assert.equal(attackerSessionIds.includes(ownerSessionId), false);

  const crossUserRevoke = await app.request("/api/auth/sessions/" + encodeURIComponent(ownerSessionId), {
    method: "DELETE",
    headers: attacker.headers,
  });
  assert.equal(crossUserRevoke.status, 404);

  const ownerStillWorks = await app.request("/api/auth/me", { headers: owner.headers });
  assert.equal(ownerStillWorks.status, 200);
});


test("production CORS preflight does not grant access to an untrusted origin", async () => {
  const previousAppEnv = process.env.APP_ENV;
  const previousCors = process.env.CORS_ORIGIN;
  process.env.APP_ENV = "production";
  process.env.CORS_ORIGIN = "https://axyronatomic.com";
  try {
    const response = await app.request("/api/auth/login", {
      method: "OPTIONS",
      headers: {
        origin: "https://evil.example",
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization,content-type",
      },
    });
    assert.equal(response.headers.get("access-control-allow-origin"), null);
  } finally {
    if (previousAppEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = previousAppEnv;
    if (previousCors === undefined) delete process.env.CORS_ORIGIN; else process.env.CORS_ORIGIN = previousCors;
  }
});

test("QvaPay webhook cannot credit an invoice using another invoice remote_id", async () => {
  const owner = await registerSecurityTestUser("webhook-owner");
  const other = await registerSecurityTestUser("webhook-other");
  const ownerInvoiceId = randomUUID();
  const otherInvoiceId = randomUUID();
  const providerId = "tx-" + randomUUID();

  state.db.insert(users).values({ id: other.userId } as any).onConflictDoNothing().run();
  state.db.insert(invoices).values([
    { id: ownerInvoiceId, userId: owner.userId, kind: "credits", amountCents: 1000, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: "intent:" + ownerInvoiceId, metaJson: JSON.stringify({ expectedCredits: 25, credits: 25 }), createdAt: new Date() },
    { id: otherInvoiceId, userId: other.userId, kind: "credits", amountCents: 1000, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: "other-" + randomUUID(), idempotencyKey: "intent:" + otherInvoiceId, metaJson: JSON.stringify({ expectedCredits: 99, credits: 99 }), createdAt: new Date() },
  ] as any).run();

  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: otherInvoiceId, status: "paid", amount: 10 });
  const signature = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");
  const response = await app.request("/api/webhooks/qvapay", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-qvapay-signature": signature,
      "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)),
    },
    body: raw,
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "invoice_correlation_mismatch");
  assert.equal(state.db.select().from(invoices).where(eq(invoices.id, ownerInvoiceId)).get()?.status, "pending");
  assert.equal(state.db.select().from(invoices).where(eq(invoices.id, otherInvoiceId)).get()?.status, "pending");
  assert.equal(state.db.select().from(creditLedger).where(eq(creditLedger.userId, owner.userId)).all().length, 0);
  assert.equal(state.db.select().from(creditLedger).where(eq(creditLedger.userId, other.userId)).all().length, 0);
});
