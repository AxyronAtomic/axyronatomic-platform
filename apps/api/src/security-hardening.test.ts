import test from "node:test";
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
