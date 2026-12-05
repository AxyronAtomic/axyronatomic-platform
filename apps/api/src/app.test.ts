import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomUUID, createHmac, createHash, generateKeyPairSync, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-api-${randomUUID()}.sqlite`;
process.env.APP_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";
process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
process.env.MAX_TOKENS_HARD = "256";
process.env.MAX_PROMPT_CHARS = "24000";
process.env.QVPAY_WEBHOOK_SECRET = "test-webhook-secret";
process.env.QVPAY_APP_SECRET = "test-webhook-secret";
process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";
try { fs.unlinkSync(process.env.DATABASE_PATH); } catch {}

const { app } = await import("./app.ts");
const { shouldExposeDevAuthTokens } = await import("./routes/auth.ts");
const { hasPermission } = await import("./middleware/auth.ts");
const { attachQvaPayProviderInvoice } = await import("./routes/admin.ts");
const { state } = await import("./lib/state.ts");
const { addLedger, getBalance, invoices, auditLog, plans, subscriptions, users } = await import("@axyron/db");
const { eq } = await import("drizzle-orm");

function canonicalJson(value: any): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

async function regLogin(suffix: string) {
  const email = `${suffix}${Date.now()}@test.local`;
  const registration = await (await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) })).json();
  if (registration.emailVerification?.devToken) {
    await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: registration.emailVerification.devToken }) });
  }
  const login = await (await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) })).json();
  return { email, token: login.token, userId: login.user.id, h: { authorization: `Bearer ${login.token}`, "content-type": "application/json" } };
}

test("compute enrollment requires device-signed local consent and consumes challenges once", async () => {
  const user = await regLogin("compute-enrollment");
  const challengeResponse = await app.request("/api/compute/enrollment/challenges", {
    method: "POST",
    headers: user.h,
  });
  assert.equal(challengeResponse.status, 201);
  const challengeBody = await challengeResponse.json();
  const challenge = challengeBody.challenge;
  const consentPolicyVersion = challengeBody.consentPolicyVersion;

  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const deviceFingerprintSha256 = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest("hex");
  const payload = {
    protocol: "axyron.compute.enrollment.v1",
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    audience: challenge.audience,
    deviceFingerprintSha256,
    consentAccepted: true,
    consentPolicyVersion,
  };
  const proof = {
    protocol: payload.protocol,
    challengeId: challenge.challengeId,
    publicKeyPem,
    deviceFingerprintSha256,
    signatureBase64Url: cryptoSign(
      null,
      Buffer.from("AXYRON-COMPUTE-DEVICE-IDENTITY-V1\\n" + canonicalJson(payload), "utf8"),
      privateKey,
    ).toString("base64url"),
    consentAccepted: true,
    consentPolicyVersion,
  };
  const enrollmentBody = {
    challengeId: challenge.challengeId,
    consentAccepted: true,
    consentPolicyVersion,
    proof,
  };
  const unsignedConsent = await app.request("/api/compute/enrollment/enroll", {
    method: "POST",
    headers: user.h,
    body: JSON.stringify({ ...enrollmentBody, proof: { ...proof, consentAccepted: false } }),
  });
  assert.equal(unsignedConsent.status, 400);

  const enrolled = await app.request("/api/compute/enrollment/enroll", {
    method: "POST",
    headers: user.h,
    body: JSON.stringify(enrollmentBody),
  });
  assert.equal(enrolled.status, 201);
  const enrolledBody = await enrolled.json();
  assert.equal(enrolledBody.node.status, "pending");

  const replay = await app.request("/api/compute/enrollment/enroll", {
    method: "POST",
    headers: user.h,
    body: JSON.stringify(enrollmentBody),
  });
  assert.equal(replay.status, 409);
});

test("development auth tokens require explicit opt-in and are never exposed in production", () => {
  assert.equal(shouldExposeDevAuthTokens({ APP_ENV: "test", EXPOSE_DEV_AUTH_TOKENS: "true" }), true);
  assert.equal(shouldExposeDevAuthTokens({ APP_ENV: "development", EXPOSE_DEV_AUTH_TOKENS: "false" }), false);
  assert.equal(shouldExposeDevAuthTokens({ APP_ENV: "production", EXPOSE_DEV_AUTH_TOKENS: "true" }), false);
  assert.equal(shouldExposeDevAuthTokens({ EXPOSE_DEV_AUTH_TOKENS: "true" }), false);
});

test("health reports the active runtime environment instead of a hard-coded development status", async () => {
  const res = await app.request("/api/health");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "test");
});

test("inference status is honest (no real provider configured)", async () => {
  const res = await app.request("/api/inference/status");
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(["pending", "configured"].includes(body.integration));
  assert.equal(body.paidExecutionAuthorized, false);
  assert.equal(body.model.id, "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE");
  assert.equal(body.model.architecture, "axyron_atomic_moe");
  assert.equal(body.model.format, "pytorch-native-checkpoint");
  assert.equal(body.model.runtime, "atomic-native-checkpoint");
  assert.equal(body.model.initialization, "random");
  assert.equal(body.model.training, "checkpoint_verified");
  assert.equal(body.model.artifact, "native_checkpoint_integrity_pinned");
  assert.equal(body.model.artifactConfig, "valid");
  assert.equal(body.model.contextLength, 2048);
  assert.equal(body.model.maxTokens, 256);
  assert.equal(body.model.pretrainedBase, null);
  assert.equal(body.model.lineage, "independent");
  assert.match(body.message, /fail-closed/);
  assert.doesNotMatch(body.message, /OnlineGPU|Colab|OnlineGPU/i);
});

test("login does not reveal whether an account exists or is email-verified", async () => {
  const email = `unverified-${randomUUID()}@test.local`;
  const registration = await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  });
  assert.equal(registration.status, 201);

  const login = (address: string) => app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: address, password: "wrong-password" }),
  });
  const [unverified, unknown] = await Promise.all([
    login(email),
    login(`unknown-${randomUUID()}@test.local`),
  ]);
  assert.equal(unverified.status, 401);
  assert.equal(unknown.status, 401);
  const unverifiedBody = await unverified.json();
  const unknownBody = await unknown.json();
  assert.equal(unverifiedBody.ok, false);
  assert.equal(unknownBody.ok, false);
  assert.equal(unverifiedBody.error, "invalid_credentials");
  assert.equal(unknownBody.error, "invalid_credentials");
  assert.equal(typeof unverifiedBody.requestId, "string");
  assert.equal(typeof unknownBody.requestId, "string");
});

test("login throttling is scoped per client address and cannot lock an account globally", async () => {
  const previousTrust = process.env.TRUST_PROXY_HEADERS;
  process.env.TRUST_PROXY_HEADERS = "true";
  try {
    const email = `login-scope-${randomUUID()}@test.local`;
    const registration = await (await app.request("/api/auth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
    })).json();
    const verified = await app.request("/api/auth/verify-email", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: registration.emailVerification.devToken }),
    });
    assert.equal(verified.status, 200);

    const attempt = (ip: string, password: string) => app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ email, password }),
    });
    for (let i = 0; i < 10; i++) assert.equal((await attempt("203.0.113.10", "wrong-password")).status, 401);
    assert.equal((await attempt("203.0.113.10", "password123")).status, 429);
    assert.equal((await attempt("203.0.113.11", "password123")).status, 200);
  } finally {
    if (previousTrust === undefined) delete process.env.TRUST_PROXY_HEADERS;
    else process.env.TRUST_PROXY_HEADERS = previousTrust;
  }
});

test("register/login/me flow", async () => {
  const u = await regLogin("u");
  const res = await app.request("/api/auth/me", { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(res.status, 200);
  const me = await res.json();
  assert.equal(me.user.email, u.email);
});

test("chat blocked when no credits", async () => {
  const u = await regLogin("c");
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const res = await app.request(`/api/chat/conversations/${conv.conversation.id}/messages`, { method: "POST", headers: u.h, body: JSON.stringify({ content: "hola" }) });
  assert.equal(res.status, 402);
});

test("chat with credits but no paid provider returns honest state and no double charge", async () => {
  const u = await regLogin("g");
  addLedger(state.db, { userId: u.userId, type: "grant_purchase", source: "admin", amount: 5, idempotencyKey: `test-grant:${u.userId}` });
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u.h, body: JSON.stringify({ title: "t" }) })).json();
  const res = await app.request(`/api/chat/conversations/${conv.conversation.id}/messages`, { method: "POST", headers: u.h, body: JSON.stringify({ content: "hola" }) });
  assert.equal(res.status, 202);
  const body = await res.json();
  assert.ok(["blocked_or_pending", "submitted", "not_configured"].includes(body.inference), JSON.stringify(body));
  assert.equal(typeof body.balance, "number");
  assert.ok(body.balance >= 4, JSON.stringify(body));
});

test("admin cannot bypass annual subscription credit allocation guard", async () => {
  const u = await regLogin("annual-admin-guard");
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, u.userId)).run();
  const planId = randomUUID();
  state.db.insert(plans).values({
    id: planId, name: "Annual guarded plan", priceCents: 19000, currency: "USD",
    interval: "year", includedCredits: 1000, active: true, contractable: true, createdAt: new Date(),
  }).run();

  const before = state.db.select().from(subscriptions).where(eq(subscriptions.userId, u.userId)).all().length;
  const response = await app.request("/api/admin/subscriptions/assign", {
    method: "POST", headers: u.h,
    body: JSON.stringify({ userId: u.userId, planId, status: "active", periodDays: 365 }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "annual_subscription_requires_paid_invoice");
  const after = state.db.select().from(subscriptions).where(eq(subscriptions.userId, u.userId)).all().length;
  assert.equal(after, before, "manual annual assignment must not create an unfunded subscription");
  assert.equal(getBalance(state.db, u.userId), 0, "manual annual assignment must not mint upfront credits");
});

test("CORE license entitlement gates device registration and enforces device limits", async () => {
  const u = await regLogin("core-license");
  const planId = randomUUID();
  const now = new Date();
  state.db.insert(plans).values({
    id: planId, name: "CORE test plan", priceCents: 2500, currency: "USD",
    interval: "month", includedCredits: 0, active: true, createdAt: now,
  }).run();
  state.db.insert(subscriptions).values({
    id: randomUUID(), userId: u.userId, planId, status: "active",
    currentPeriodEnd: new Date(Date.now() + 30 * 86400_000), createdAt: now,
  }).run();

  const inactive = await app.request("/api/core/license", { headers: u.h });
  assert.equal(inactive.status, 200);
  assert.equal((await inactive.json()).status, "inactive");

  state.db.update(users).set({ role: "admin" }).where(eq(users.id, u.userId)).run();
  const grant = await app.request(`/api/admin/core/plan-entitlements/${planId}`, {
    method: "PUT", headers: u.h,
    body: JSON.stringify({ enabled: true, maxDevices: 1, offlineGraceHours: 72 }),
  });
  assert.equal(grant.status, 200);

  const register = (deviceId: string) => app.request("/api/core/installations", {
    method: "POST", headers: u.h,
    body: JSON.stringify({ deviceId, deviceName: "Test workstation", platform: "linux", coreVersion: "1.2.3" }),
  });
  const first = await register(randomUUID());
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.ok, true);
  assert.equal(firstBody.installation.status, "active");

  const blocked = await register(randomUUID());
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, "device_limit_reached");

  const revoked = await app.request(`/api/core/installations/${firstBody.installation.id}`, {
    method: "DELETE", headers: u.h,
  });
  assert.equal(revoked.status, 200);
  const second = await register(randomUUID());
  assert.equal(second.status, 201);
  const secondBody = await second.json();

  const previousPrivateKey = process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY;
  const previousKeyId = process.env.AXYRON_CORE_LICENSE_KEY_ID;
  delete process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY;
  delete process.env.AXYRON_CORE_LICENSE_KEY_ID;
  const missingSigner = await app.request(`/api/core/installations/${secondBody.installation.id}/lease`, {
    method: "POST", headers: u.h,
  });
  assert.equal(missingSigner.status, 503);
  assert.equal((await missingSigner.json()).error, "license_signing_unavailable");

  const pair = generateKeyPairSync("ed25519");
  process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY = pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  process.env.AXYRON_CORE_LICENSE_KEY_ID = "test-ed25519-key";
  try {
    const leaseResponse = await app.request(`/api/core/installations/${secondBody.installation.id}/lease`, {
      method: "POST", headers: u.h,
    });
    assert.equal(leaseResponse.status, 200);
    const leaseBody = await leaseResponse.json();
    const parts = leaseBody.token.split(".");
    assert.equal(parts.length, 3);
    assert.equal(cryptoVerify(
      null, Buffer.from(parts[0] + "." + parts[1], "ascii"),
      pair.publicKey, Buffer.from(parts[2], "base64url"),
    ), true);
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    assert.equal(claims.installation_id, secondBody.installation.id);
    assert.equal(claims.device_id, secondBody.installation.device_id);
    assert.equal(claims.account_id, u.userId);
    assert.equal(claims.aud, "axyron-core");
    assert.ok(claims.exp <= claims.offline_until);
  } finally {
    if (previousPrivateKey === undefined) delete process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY;
    else process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY = previousPrivateKey;
    if (previousKeyId === undefined) delete process.env.AXYRON_CORE_LICENSE_KEY_ID;
    else process.env.AXYRON_CORE_LICENSE_KEY_ID = previousKeyId;
  }

  const license = await app.request("/api/core/license", { headers: u.h });
  const licenseBody = await license.json();
  assert.equal(licenseBody.status, "active");
  assert.equal(licenseBody.maxDevices, 1);
  assert.equal(licenseBody.installations.filter((item: any) => item.status === "active").length, 1);
});

test("admin endpoint forbidden for normal user", async () => {
  const u = await regLogin("a");
  const res = await app.request("/api/admin/summary", { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(res.status, 403);
});

test("admin credit adjustments are atomic, idempotent, bounded and audited", async () => {
  const u = await regLogin("credit-adjust-admin");
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, u.userId)).run();

  const grant = await app.request("/api/admin/credits/adjust", {
    method: "POST", headers: { ...u.h, "Idempotency-Key": "credit-adjust-001" },
    body: JSON.stringify({ userId: u.userId, amount: 50, reason: "production ledger test grant" }),
  });
  assert.equal(grant.status, 200);
  const grantBody = await grant.json();
  assert.equal(grantBody.idempotent, false);
  assert.equal(getBalance(state.db, u.userId), 50);

  const replay = await app.request("/api/admin/credits/adjust", {
    method: "POST", headers: { ...u.h, "Idempotency-Key": "credit-adjust-001" },
    body: JSON.stringify({ userId: u.userId, amount: 50, reason: "production ledger test grant" }),
  });
  const replayBody = await replay.json();
  assert.equal(replay.status, 200, JSON.stringify(replayBody));
  assert.equal(replayBody.idempotent, true);
  assert.equal(getBalance(state.db, u.userId), 50);

  const conflict = await app.request("/api/admin/credits/adjust", {
    method: "POST", headers: { ...u.h, "Idempotency-Key": "credit-adjust-001" },
    body: JSON.stringify({ userId: u.userId, amount: 40, reason: "different payload" }),
  });
  assert.equal(conflict.status, 409);
  assert.equal(getBalance(state.db, u.userId), 50);

  const debit = await app.request("/api/admin/credits/adjust", {
    method: "POST", headers: { ...u.h, "Idempotency-Key": "credit-adjust-002" },
    body: JSON.stringify({ userId: u.userId, amount: -20, reason: "production ledger test debit" }),
  });
  assert.equal(debit.status, 200);
  assert.equal(getBalance(state.db, u.userId), 30);

  const audit = state.db.select().from(auditLog).all().filter((row: any) => row.action === "credits.adjusted" && row.targetId === u.userId);
  assert.equal(audit.length, 2);
  assert.ok(audit.every((row: any) => JSON.parse(row.metaJson || "{}").ledgerId));
});
test("admin summary writes durable start and completion audit events", async () => {
  const u = await regLogin("audit");
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, u.userId)).run();
  const before = state.db.select().from(auditLog).all().length;
  const res = await app.request("/api/admin/summary", { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(res.status, 200);
  const rows = state.db.select().from(auditLog).all().slice(before);
  const start = rows.find((row: { action: string; targetId: string | null }) => row.action === "admin.request_started" && row.targetId === "/api/admin/summary");
  const finish = rows.find((row: { action: string; targetId: string | null }) => row.action === "admin.request_completed" && row.targetId === "/api/admin/summary");
  assert.ok(start, "admin access must be durably recorded before privileged work");
  assert.ok(finish, "admin request outcome must be recorded");
  assert.equal(JSON.parse(finish.metaJson || "{}").state, "completed");
});

test("admin commercial catalog enforces sellability and offer price guards", async () => {
  const u = await regLogin("catalog");
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, u.userId)).run();
  const blocked = await app.request("/api/admin/plans", {
    method: "POST", headers: u.h,
    body: JSON.stringify({ name: "No credits", priceCents: 1000, interval: "month", includedCredits: 0, active: true, contractable: true }),
  });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, "plan_contractable_requires_credits");

  const created = await app.request("/api/admin/plans", {
    method: "POST", headers: u.h,
    body: JSON.stringify({ name: "Catalog Plan", priceCents: 1000, interval: "month", includedCredits: 10, active: true, contractable: true }),
  });
  assert.equal(created.status, 201);
  const planId = (await created.json()).id as string;

  const now = Date.now();
  const window = { startsAt: new Date(now).toISOString(), endsAt: new Date(now + 86400_000).toISOString() };
  const overpriced = await app.request("/api/admin/offers", {
    method: "POST", headers: u.h, body: JSON.stringify({ planId, label: "Too high", promoPriceCents: 1200, ...window }),
  });
  assert.equal(overpriced.status, 409);
  assert.equal((await overpriced.json()).error, "promo_price_must_be_below_plan_price");

  const offer = await app.request("/api/admin/offers", {
    method: "POST", headers: u.h, body: JSON.stringify({ planId, label: "Launch", promoPriceCents: 800, ...window }),
  });
  assert.equal(offer.status, 201);
  const offerId = (await offer.json()).id as string;

  const unpublish = await app.request(`/api/admin/plans/${planId}`, {
    method: "PATCH", headers: u.h, body: JSON.stringify({ active: false }),
  });
  assert.equal(unpublish.status, 200);
  assert.equal((await unpublish.json()).plan.contractable, false, "unpublishing must clear the sell gate");
  assert.equal(state.db.select().from(plans).where(eq(plans.id, planId)).get()?.contractable, false);

  const offers = await (await app.request("/api/admin/offers", { headers: { authorization: `Bearer ${u.token}` } })).json();
  assert.ok(offers.offers.some((row: any) => row.id === offerId), "created offer must be listed");
});

test("user data separation conversations", async () => {
  const u1 = await regLogin("s1"); const u2 = await regLogin("s2");
  const conv = await (await app.request("/api/chat/conversations", { method: "POST", headers: u1.h, body: JSON.stringify({ title: "p" }) })).json();
  const res = await app.request(`/api/chat/conversations/${conv.conversation.id}/messages`, { headers: { authorization: `Bearer ${u2.token}` } });
  assert.equal(res.status, 404);
});

test("openapi served", async () => {
  const res = await app.request("/api/openapi.json");
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.openapi, "3.1.0");
});

test("qvapay webhook requires valid signature and is idempotent for paid invoice", async () => {
  const u = await regLogin("w");
  const invId = randomUUID();
  const providerId = `tx-${randomUUID()}`;
  state.db.insert(invoices).values({ id: invId, userId: u.userId, kind: "credits", amountCents: 1000, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: `intent:${invId}`, metaJson: JSON.stringify({ expectedCredits: 25, credits: 25 }), createdAt: new Date() }).run();
  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: invId, status: "paid", amount: 10, credits: 999999 });
  const bad = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": "sha256=deadbeef", "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)) }, body: raw });
  assert.equal(bad.status, 401);
  const sig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");
  const ok = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": sig, "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)) }, body: raw });
  assert.equal(ok.status, 200);
  const ok2 = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": sig, "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)) }, body: raw });
  assert.equal(ok2.status, 200);
  const body2 = await ok2.json();
  assert.equal(body2.idempotent, true);
  const inv = state.db.select().from(invoices).where(eq(invoices.id, invId)).get();
  assert.equal(inv?.status, "paid");
  assert.equal(getBalance(state.db, u.userId), 25, "webhook must grant only server-stored invoice credits, not payload-supplied credits");
});

test("billing calculates purchase amount server-side and ignores client amount", async () => {
  const u = await regLogin("billm");
  const pricing = await (await app.request("/api/billing/pricing", { headers: { authorization: `Bearer ${u.token}` } })).json();
  assert.equal(pricing.unitPriceCents, 10);
  const res = await app.request("/api/billing/credits/purchase-intent", { method: "POST", headers: u.h, body: JSON.stringify({ credits: 10, amountCents: 1, currency: "EUR" }) });
  assert.equal(res.status, 202);
  const b = await res.json();
  assert.equal(b.amountCents, 100);
  assert.equal(b.currency, "USD");
  const invoice = state.db.select().from(invoices).where(eq(invoices.id, b.invoiceId)).get();
  assert.equal(invoice?.amountCents, 100, "stored invoice amount must be calculated by the server");
  assert.equal(invoice?.currency, "USD");
});

test("credit purchase intent reuses client idempotency keys and rejects changed payloads", async () => {
  const u = await regLogin("creditidem");
  const key = `credits-client-${randomUUID()}`;
  const path = "/api/billing/credits/purchase-intent";
  const headers = { ...u.h, "Idempotency-Key": key };
  const first = await app.request(path, {
    method: "POST", headers, body: JSON.stringify({ credits: 8, description: "same purchase" }),
  });
  assert.equal(first.status, 202);
  const firstBody = await first.json();
  assert.equal(firstBody.idempotent, false);

  const replay = await app.request(path, {
    method: "POST", headers, body: JSON.stringify({ credits: 8, description: "different description is not a billing change" }),
  });
  assert.equal(replay.status, 202);
  const replayBody = await replay.json();
  assert.equal(replayBody.invoiceId, firstBody.invoiceId);
  assert.equal(replayBody.idempotent, true);

  const mismatch = await app.request(path, {
    method: "POST", headers, body: JSON.stringify({ credits: 9 }),
  });
  assert.equal(mismatch.status, 409);
  assert.equal((await mismatch.json()).error, "idempotency_key_payload_mismatch");

  const stored = state.db.select().from(invoices).where(eq(invoices.id, firstBody.invoiceId)).get();
  assert.equal(stored?.amountCents, 80);
  assert.equal(getBalance(state.db, u.userId), 0, "purchase intent alone must never grant credits");
});

test("concurrent credit purchase retries with one idempotency key reserve one invoice", async () => {
  const u = await regLogin("creditidemrace");
  const key = `credits-race-${randomUUID()}`;
  const request = () => app.request("/api/billing/credits/purchase-intent", {
    method: "POST",
    headers: { ...u.h, "Idempotency-Key": key },
    body: JSON.stringify({ credits: 12 }),
  });
  const responses = await Promise.all([request(), request()]);
  assert.deepEqual(responses.map((r) => r.status), [202, 202]);
  const bodies = await Promise.all(responses.map((r) => r.json()));
  assert.equal(bodies[0].invoiceId, bodies[1].invoiceId);
  assert.equal(bodies.filter((b: any) => b.idempotent === false).length, 1);
  assert.equal(bodies.filter((b: any) => b.idempotent === true).length, 1);
  const rows = state.db.select().from(invoices).where(eq(invoices.idempotencyKey, `credits-intent:${u.userId}:${key}`)).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].amountCents, 120);
  assert.equal(getBalance(state.db, u.userId), 0);
});

test("credit purchase idempotency keys are validated and scoped per account", async () => {
  const firstUser = await regLogin("creditidemscopea");
  const secondUser = await regLogin("creditidemscopeb");
  const path = "/api/billing/credits/purchase-intent";
  const invalid = await app.request(path, {
    method: "POST",
    headers: { ...firstUser.h, "Idempotency-Key": "short" },
    body: JSON.stringify({ credits: 3 }),
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).error, "invalid_idempotency_key");

  const key = `shared-client-key-${randomUUID()}`;
  const create = (user: typeof firstUser) => app.request(path, {
    method: "POST",
    headers: { ...user.h, "Idempotency-Key": key },
    body: JSON.stringify({ credits: 3 }),
  });
  const [firstResponse, secondResponse] = await Promise.all([create(firstUser), create(secondUser)]);
  assert.equal(firstResponse.status, 202);
  assert.equal(secondResponse.status, 202);
  const [first, second] = await Promise.all([firstResponse.json(), secondResponse.json()]);
  assert.notEqual(first.invoiceId, second.invoiceId);
  assert.equal(first.idempotent, false);
  assert.equal(second.idempotent, false);
});

test("qvapay webhook rejects amount mismatch and never grants credits", async () => {
  const u = await regLogin("wm");
  const invId = randomUUID();
  const providerId = `tx-${randomUUID()}`;
  state.db.insert(invoices).values({ id: invId, userId: u.userId, kind: "credits", amountCents: 1000, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: `intent:${invId}`, metaJson: JSON.stringify({ expectedCredits: 25 }), createdAt: new Date() }).run();
  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: invId, status: "paid", amount: 99 });
  const sig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");
  const res = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": sig, "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)) }, body: raw });
  assert.equal(res.status, 200);
  const b = await res.json();
  assert.equal(b.ok, false);
  const inv = state.db.select().from(invoices).where(eq(invoices.id, invId)).get();
  assert.equal(inv?.status, "pending");
});

test("session list and logout-all revoke sessions", async () => {
  const u = await regLogin("sess");
  const s1 = await (await app.request("/api/auth/sessions", { headers: { authorization: `Bearer ${u.token}` } })).json();
  assert.equal(s1.ok, true);
  assert.ok(Array.isArray(s1.sessions));
  const out = await app.request("/api/auth/logout-all", { method: "POST", headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(out.status, 200);
  const me = await app.request("/api/auth/me", { headers: { authorization: `Bearer ${u.token}` } });
  assert.equal(me.status, 401);
});

test("auth tokens are single-use and password reset revokes sessions (atomic)", async () => {
  const email = `rt${Date.now()}@test.local`;
  const reg = await (await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) })).json();
  const devToken = reg?.emailVerification?.devToken;
  assert.ok(devToken, "dev token should be available in test env");
  const v1 = await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: devToken }) });
  assert.equal(v1.status, 200);
  const v2 = await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: devToken }) });
  assert.equal(v2.status, 400);
  await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  const pr = await (await app.request("/api/auth/password-reset/request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) })).json();
  assert.ok(pr.devToken);
  const c1 = await app.request("/api/auth/password-reset/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: pr.devToken, password: "newpassword123" }) });
  assert.equal(c1.status, 200);
  const c2 = await app.request("/api/auth/password-reset/confirm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: pr.devToken, password: "otherpassword123" }) });
  assert.equal(c2.status, 400);
});


test("auth one-time tokens cannot be consumed concurrently more than once", async () => {
  const email = `atomic-token-${Date.now()}@test.local`;
  const registration = await (await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  })).json() as any;
  const token = registration.emailVerification?.devToken;
  assert.ok(token, "test environment should expose verification token");

  const attempts = await Promise.all([1, 2].map(() => app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  })));
  assert.deepEqual(attempts.map((response) => response.status).sort(), [200, 400]);
});

test("QvaPay merchant webhook rejects undocumented aliases, TopUp payloads and wrong remote_id", async () => {
  const u = await regLogin("strict");
  const invId = randomUUID();
  const providerId = `tx-${randomUUID()}`;
  state.db.insert(invoices).values({ id: invId, userId: u.userId, kind: "credits", amountCents: 1000, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: `intent:${invId}`, metaJson: JSON.stringify({ credits: 25 }), createdAt: new Date() }).run();
  const ts = String(Math.floor(Date.now() / 1000));
  const aliasRaw = JSON.stringify({ transaction_uuid: providerId, remote_id: invId, status: "paid", amount: 10 });
  const aliasSig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(aliasRaw).digest("hex");
  const alias = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-signature": aliasSig, "x-qvapay-timestamp": ts }, body: aliasRaw });
  assert.equal(alias.status, 401);

  const topupRaw = JSON.stringify({ uuid: providerId, status: "paid", amount: "10", is_partial: false });
  const topupSig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(topupRaw).digest("hex");
  const topup = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": topupSig, "x-qvapay-timestamp": ts }, body: topupRaw });
  assert.equal(topup.status, 400);

  const wrongRaw = JSON.stringify({ transaction_uuid: providerId, remote_id: randomUUID(), status: "paid", amount: 10 });
  const wrongSig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(wrongRaw).digest("hex");
  const wrong = await app.request("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": wrongSig, "x-qvapay-timestamp": ts }, body: wrongRaw });
  assert.equal(wrong.status, 409);
  const inv = state.db.select().from(invoices).where(eq(invoices.id, invId)).get();
  assert.equal(inv?.status, "pending");
  assert.equal(getBalance(state.db, u.userId), 0);
});


test("account activity endpoint returns only the authenticated user's audit events", async () => {
  const u1 = await regLogin("activity1");
  const u2 = await regLogin("activity2");
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: u1.userId, action: "test.private_activity_marker", targetType: "test", targetId: "private", createdAt: new Date() }).run();
  const res = await app.request("/api/auth/activity", { headers: { authorization: `Bearer ${u1.token}` } });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.activity));
  assert.ok(body.activity.some((item: any) => item.action === "test.private_activity_marker"));
  assert.ok(body.activity.every((item: any) => !("metaJson" in item) && !("meta_json" in item)));
  const other = await app.request("/api/auth/activity", { headers: { authorization: `Bearer ${u2.token}` } });
  const otherBody = await other.json();
  assert.ok(otherBody.activity.every((item: any) => item.action !== "test.private_activity_marker"));
});


test("RBAC permission matrix denies unknown roles and grants only explicit permissions", () => {
  assert.equal(hasPermission("admin", "admin:read"), true);
  assert.equal(hasPermission("admin", "billing:manage"), true);
  assert.equal(hasPermission("user", "admin:read"), false);
  assert.equal(hasPermission("user", "credits:adjust"), false);
  assert.equal(hasPermission("billing_admin", "billing:manage"), false, "unconfigured roles fail closed");
  assert.equal(hasPermission("unknown", "admin:write"), false);
});


test("verified subscription invoice activates once and renewal advances one period once", async () => {
  const u = await regLogin("subflow");
  const planId = randomUUID();
  state.db.insert(plans).values({ id: planId, name: "Starter", priceCents: 1500, currency: "USD", interval: "month", includedCredits: 40, active: true, createdAt: new Date() }).run();

  const invoiceId = randomUUID();
  const providerId = `sub-tx-${randomUUID()}`;
  state.db.insert(invoices).values({
    id: invoiceId, userId: u.userId, kind: "subscription", amountCents: 1500, currency: "USD",
    status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: `sub-intent:${invoiceId}`,
    metaJson: JSON.stringify({ planId, credits: 40, periodDays: 30, subscriptionAction: "new" }), createdAt: new Date(),
  }).run();
  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: invoiceId, status: "paid", amount: 15 });
  const sig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");
  const headers = { "content-type": "application/json", "x-qvapay-signature": sig, "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)) };
  const paid = await app.request("/api/webhooks/qvapay", { method: "POST", headers, body: raw });
  assert.equal(paid.status, 200);
  const created = state.db.select().from(subscriptions).where(eq(subscriptions.planId, planId)).get();
  assert.ok(created);
  assert.equal(created?.status, "active");
  assert.equal(getBalance(state.db, u.userId), 40);

  const duplicate = await app.request("/api/webhooks/qvapay", { method: "POST", headers, body: raw });
  assert.equal(duplicate.status, 200);
  assert.equal(getBalance(state.db, u.userId), 40);

  const priorEnd = new Date(created!.currentPeriodEnd).getTime();
  const renewalId = randomUUID();
  const renewalProviderId = `renew-tx-${randomUUID()}`;
  state.db.insert(invoices).values({
    id: renewalId, userId: u.userId, kind: "subscription", amountCents: 1500, currency: "USD",
    status: "pending", provider: "qvapay", providerInvoiceId: renewalProviderId, idempotencyKey: `renew:${renewalId}`,
    metaJson: JSON.stringify({ planId, credits: 40, periodDays: 30, subscriptionAction: "renewal", subscriptionId: created!.id }), createdAt: new Date(),
  }).run();
  const renewalRaw = JSON.stringify({ transaction_uuid: renewalProviderId, remote_id: renewalId, status: "paid", amount: 15 });
  const renewalSig = "sha256=" + createHmac("sha256", "test-webhook-secret").update(renewalRaw).digest("hex");
  const renewalHeaders = { ...headers, "x-qvapay-signature": renewalSig };
  const renewed = await app.request("/api/webhooks/qvapay", { method: "POST", headers: renewalHeaders, body: renewalRaw });
  assert.equal(renewed.status, 200);
  const afterRenewal = state.db.select().from(subscriptions).where(eq(subscriptions.id, created!.id)).get();
  assert.ok(new Date(afterRenewal!.currentPeriodEnd).getTime() >= priorEnd + 29 * 86400_000);
  assert.equal(getBalance(state.db, u.userId), 80);
  const renewalReplay = await app.request("/api/webhooks/qvapay", { method: "POST", headers: renewalHeaders, body: renewalRaw });
  assert.equal(renewalReplay.status, 200);
  assert.equal(getBalance(state.db, u.userId), 80);
});


test("QvaPay annual subscription settlement grants the first monthly allowance only", async () => {
  const u = await regLogin("annual-webhook-guard");
  const planId = randomUUID();
  state.db.insert(plans).values({
    id: planId, name: "Annual plan", priceCents: 19000, currency: "USD",
    interval: "year", includedCredits: 500, active: true, createdAt: new Date(),
  }).run();
  const invoiceId = randomUUID();
  const providerId = "annual-tx-" + randomUUID();
  state.db.insert(invoices).values({
    id: invoiceId, userId: u.userId, kind: "subscription", amountCents: 19000, currency: "USD",
    status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: "annual:" + invoiceId,
    metaJson: JSON.stringify({ planId, credits: 500, periodDays: 365, subscriptionAction: "new" }), createdAt: new Date(),
  }).run();
  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: invoiceId, status: "paid", amount: 190 });
  const signature = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");
  const response = await app.request("/api/webhooks/qvapay", {
    method: "POST",
    headers: { "content-type": "application/json", "x-qvapay-signature": signature, "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)) },
    body: raw,
  });
  assert.equal(response.status, 200);
  assert.equal(state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get()?.status, "paid");
  assert.equal(state.db.select().from(subscriptions).where(eq(subscriptions.planId, planId)).all().length, 1);
  assert.equal(getBalance(state.db, u.userId), 500);
});

test("subscription checkout refuses plans with zero included credits", async () => {
  const u = await regLogin("zero-credit-plan-guard");
  const planId = randomUUID();
  state.db.insert(plans).values({
    id: planId, name: "Uncalibrated plan", priceCents: 1900, currency: "USD",
    interval: "month", includedCredits: 0, active: true, contractable: true, createdAt: new Date(),
  }).run();
  const response = await app.request("/api/billing/subscriptions/checkout", {
    method: "POST", headers: u.h, body: JSON.stringify({ planId }),
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "plan_not_contractable");
  assert.equal(state.db.select().from(invoices).where(eq(invoices.userId, u.userId)).all().length, 0);
});

test("subscription checkout and renewal intents are idempotent before payment", async () => {
  const u = await regLogin("subintent");
  const planId = randomUUID();
  state.db.insert(plans).values({ id: planId, name: "Pro", priceCents: 2500, currency: "USD", interval: "month", includedCredits: 100, active: true, contractable: true, createdAt: new Date() }).run();
  const checkoutBody = JSON.stringify({ planId });
  const first = await app.request("/api/billing/subscriptions/checkout", { method: "POST", headers: u.h, body: checkoutBody });
  assert.equal(first.status, 202);
  const firstBody = await first.json();
  assert.equal(firstBody.amountCents, 2500);
  const second = await app.request("/api/billing/subscriptions/checkout", { method: "POST", headers: u.h, body: checkoutBody });
  assert.equal(second.status, 202);
  const secondBody = await second.json();
  assert.equal(secondBody.invoiceId, firstBody.invoiceId);
  assert.equal(secondBody.idempotent, true);
  // Abandon the checkout invoice: a still-pending subscription invoice blocks
  // any further subscription intent, which is the intended double-charge guard.
  state.db.update(invoices).set({ status: "canceled" }).where(eq(invoices.id, firstBody.invoiceId)).run();

  const subscriptionId = randomUUID();
  state.db.insert(subscriptions).values({ id: subscriptionId, userId: u.userId, planId, status: "active", currentPeriodEnd: new Date(Date.now() + 10 * 86400_000), createdAt: new Date() }).run();
  const renewPath = `/api/billing/subscriptions/${subscriptionId}/renew-intent`;
  const renewal1 = await app.request(renewPath, { method: "POST", headers: u.h });
  assert.equal(renewal1.status, 202);
  const renewalBody1 = await renewal1.json();
  const renewal2 = await app.request(renewPath, { method: "POST", headers: u.h });
  assert.equal(renewal2.status, 202);
  const renewalBody2 = await renewal2.json();
  assert.equal(renewalBody2.invoiceId, renewalBody1.invoiceId);
  assert.equal(renewalBody2.idempotent, true);
});


test("customer can list and cancel only their own active subscription", async () => {
  const u1 = await regLogin("subowner");
  const u2 = await regLogin("subother");
  const planId = randomUUID();
  state.db.insert(plans).values({ id: planId, name: "Account Plan", priceCents: 1200, currency: "USD", interval: "month", includedCredits: 10, active: true, createdAt: new Date() }).run();
  const subscriptionId = randomUUID();
  state.db.insert(subscriptions).values({ id: subscriptionId, userId: u1.userId, planId, status: "active", currentPeriodEnd: new Date(Date.now() + 86400_000), createdAt: new Date() }).run();
  const list = await app.request("/api/billing/subscriptions", { headers: { authorization: `Bearer ${u1.token}` } });
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.ok(listBody.subscriptions.some((item: any) => item.id === subscriptionId));
  const forbidden = await app.request(`/api/billing/subscriptions/${subscriptionId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${u2.token}` } });
  assert.equal(forbidden.status, 404);
  const canceled = await app.request(`/api/billing/subscriptions/${subscriptionId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${u1.token}` } });
  assert.equal(canceled.status, 200);
  const replay = await app.request(`/api/billing/subscriptions/${subscriptionId}/cancel`, { method: "POST", headers: { authorization: `Bearer ${u1.token}` } });
  assert.equal(replay.status, 404);
});


test("provider transaction UUID cannot be attached to two local invoices", async () => {
  const u = await regLogin("uniqueprovider");
  const providerId = `unique-${randomUUID()}`;
  const firstId = randomUUID();
  state.db.insert(invoices).values({ id: firstId, userId: u.userId, kind: "credits", amountCents: 100, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: `provider-unique:${firstId}`, metaJson: JSON.stringify({ credits: 1 }), createdAt: new Date() }).run();
  assert.throws(() => state.db.insert(invoices).values({ id: randomUUID(), userId: u.userId, kind: "credits", amountCents: 100, currency: "USD", status: "pending", provider: "qvapay", providerInvoiceId: providerId, idempotencyKey: `provider-unique:${randomUUID()}`, metaJson: JSON.stringify({ credits: 1 }), createdAt: new Date() }).run());
});


test("profile display name is editable only for the authenticated account", async () => {
  const u1 = await regLogin("profileone");
  const u2 = await regLogin("profiletwo");
  const update = await app.request("/api/auth/profile", { method: "PATCH", headers: u1.h, body: JSON.stringify({ displayName: "Axyron Member" }) });
  assert.equal(update.status, 200);
  const me1 = await app.request("/api/auth/me", { headers: u1.h });
  const me1Body = await me1.json();
  assert.equal(me1Body.user.displayName, "Axyron Member");
  const me2 = await app.request("/api/auth/me", { headers: u2.h });
  const me2Body = await me2.json();
  assert.notEqual(me2Body.user.displayName, "Axyron Member");
  const invalid = await app.request("/api/auth/profile", { method: "PATCH", headers: u1.h, body: JSON.stringify({ displayName: " " }) });
  assert.equal(invalid.status, 400);
});


test("unverified accounts cannot log in and can request a verification resend without enumeration", async () => {
  const email = `unverified${Date.now()}@test.local`;
  const registration = await (await app.request("/api/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123", acceptTerms: true }) })).json();
  const login = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  const missingLogin = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: `missing${Date.now()}@test.local`, password: "password123" }) });
  assert.equal(login.status, 401);
  assert.equal(missingLogin.status, 401);
  const loginBody = await login.json();
  const missingLoginBody = await missingLogin.json();
  assert.equal(loginBody.ok, false);
  assert.equal(missingLoginBody.ok, false);
  assert.equal(loginBody.error, "invalid_credentials");
  assert.equal(missingLoginBody.error, "invalid_credentials");
  assert.equal(typeof loginBody.requestId, "string");
  assert.equal(typeof missingLoginBody.requestId, "string");
  const resend = await app.request("/api/auth/email-verification/request", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }) });
  assert.equal(resend.status, 200);
  const resendBody = await resend.json();
  assert.equal(resendBody.ok, true);
  assert.ok(resendBody.devToken);
  const verified = await app.request("/api/auth/verify-email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: resendBody.devToken }) });
  assert.equal(verified.status, 200);
  assert.equal((await verified.json()).ok, true);
  const loginAfter = await app.request("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  assert.equal(loginAfter.status, 200);
});


test("QvaPay provider reference recovery is atomic and rejects cross-invoice reuse", async () => {
  const u = await regLogin("providerrecovery");
  const firstId = randomUUID();
  const secondId = randomUUID();
  const providerId = `recovered-${randomUUID()}`;
  for (const id of [firstId, secondId]) {
    state.db.insert(invoices).values({
      id, userId: u.userId, kind: "credits", amountCents: 1000, currency: "USD",
      status: "pending", provider: "qvapay", providerInvoiceId: null,
      idempotencyKey: `provider-recovery:${id}`, metaJson: JSON.stringify({ credits: 10 }), createdAt: new Date(),
    }).run();
  }

  assert.equal(await attachQvaPayProviderInvoice(firstId, providerId), "attached");
  assert.equal(await attachQvaPayProviderInvoice(firstId, providerId), "already_attached");
  assert.equal(await attachQvaPayProviderInvoice(secondId, providerId), "conflict");
  assert.equal(await attachQvaPayProviderInvoice(firstId, `different-${providerId}`), "conflict");

  const first = state.db.select().from(invoices).where(eq(invoices.id, firstId)).get();
  const second = state.db.select().from(invoices).where(eq(invoices.id, secondId)).get();
  assert.equal(first?.providerInvoiceId, providerId);
  assert.equal(second?.providerInvoiceId, null);
});

test("QvaPay reconciliation is admin-only and fails closed without app credentials", async () => {
  const u = await regLogin("reconcile");
  const invoiceId = randomUUID();
  state.db.insert(invoices).values({
    id: invoiceId, userId: u.userId, kind: "credits", amountCents: 1000, currency: "USD",
    status: "pending", provider: "qvapay", providerInvoiceId: `reconcile-${randomUUID()}`,
    idempotencyKey: `reconcile:${invoiceId}`, metaJson: JSON.stringify({ credits: 10 }), createdAt: new Date(),
  }).run();
  const path = `/api/admin/invoices/${invoiceId}/reconcile`;
  const forbidden = await app.request(path, { method: "POST", headers: u.h });
  assert.equal(forbidden.status, 403);
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, u.userId)).run();
  const noCredentials = await app.request(path, { method: "POST", headers: u.h });
  assert.equal(noCredentials.status, 503);
  assert.equal((await noCredentials.json()).error, "qvapay_app_credentials_required");
  const page = await app.request("/api/admin/qvapay/reconcile-page", { method: "POST", headers: u.h, body: JSON.stringify({ page: 1, take: 50 }) });
  assert.equal(page.status, 503);
});


test("subscription checkout rejects non-billable zero-price plans", async () => {
  const u = await regLogin("zeroplan");
  const planId = randomUUID();
  state.db.insert(plans).values({ id: planId, name: "Invalid Free Plan", priceCents: 0, currency: "USD", interval: "month", includedCredits: 10, active: true, contractable: true, createdAt: new Date() }).run();
  const res = await app.request("/api/billing/subscriptions/checkout", { method: "POST", headers: u.h, body: JSON.stringify({ planId }) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "plan_not_billable");
});


test("concurrent duplicate QvaPay callbacks grant credits exactly once", async () => {
  const u = await regLogin("concurrentwebhook");
  const invoiceId = randomUUID();
  const providerId = `concurrent-${randomUUID()}`;
  state.db.insert(invoices).values({
    id: invoiceId, userId: u.userId, kind: "credits", amountCents: 500, currency: "USD",
    status: "pending", provider: "qvapay", providerInvoiceId: providerId,
    idempotencyKey: `concurrent:${invoiceId}`, metaJson: JSON.stringify({ credits: 17 }), createdAt: new Date(),
  }).run();
  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: invoiceId, status: "paid", amount: 5 });
  const signature = "sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex");
  const headers = {
    "content-type": "application/json",
    "x-qvapay-signature": signature,
    "x-qvapay-timestamp": String(Math.floor(Date.now() / 1000)),
  };
  const responses = await Promise.all([
    app.request("/api/webhooks/qvapay", { method: "POST", headers, body: raw }),
    app.request("/api/webhooks/qvapay", { method: "POST", headers, body: raw }),
  ]);
  for (const response of responses) assert.equal(response.status, 200);
  assert.equal(getBalance(state.db, u.userId), 17);
  const invoice = state.db.select().from(invoices).where(eq(invoices.id, invoiceId)).get();
  assert.equal(invoice?.status, "paid");
});

test("support tickets are private to their owner and admin replies/status changes persist", async () => {
  const owner = await regLogin("support-owner");
  const other = await regLogin("support-other");
  const adminUser = await regLogin("support-admin");
  state.db.update(users).set({ role: "admin" }).where(eq(users.id, adminUser.userId)).run();

  const created = await app.request("/api/support/tickets", {
    method: "POST", headers: owner.h,
    body: JSON.stringify({ subject: "No puedo acceder al panel", message: "Al iniciar sesión el panel no termina de cargar.", priority: "high" }),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json() as any;
  const ticketId = createdBody.ticket.id;
  assert.equal(createdBody.ticket.status, "open");

  const forbiddenRead = await app.request(`/api/support/tickets/${ticketId}`, { headers: other.h });
  assert.equal(forbiddenRead.status, 404);

  const adminList = await app.request("/api/admin/support/tickets?limit=100", { headers: adminUser.h });
  assert.equal(adminList.status, 200);
  assert.ok((await adminList.json() as any).tickets.some((ticket: any) => ticket.id === ticketId));

  const initialThread = await app.request(`/api/admin/support/tickets/${ticketId}`, { headers: adminUser.h });
  assert.equal(initialThread.status, 200);
  assert.equal((await initialThread.json() as any).messages.length, 1);

  const reply = await app.request(`/api/admin/support/tickets/${ticketId}/replies`, {
    method: "POST", headers: adminUser.h,
    body: JSON.stringify({ message: "Estamos revisando el problema. ¿Puedes indicarnos el navegador que utilizas?" }),
  });
  assert.equal(reply.status, 200);

  const resolve = await app.request(`/api/admin/support/tickets/${ticketId}`, {
    method: "PATCH", headers: adminUser.h,
    body: JSON.stringify({ status: "resolved" }),
  });
  assert.equal(resolve.status, 200);

  const ownerThread = await app.request(`/api/support/tickets/${ticketId}`, { headers: owner.h });
  assert.equal(ownerThread.status, 200);
  const ownerBody = await ownerThread.json() as any;
  assert.equal(ownerBody.messages.length, 2);
  assert.match(ownerBody.messages[1].body, /Estamos revisando/);

  const followUp = await app.request(`/api/support/tickets/${ticketId}/replies`, {
    method: "POST", headers: owner.h,
    body: JSON.stringify({ message: "Utilizo Chrome actualizado en Windows." }),
  });
  assert.equal(followUp.status, 201);
  const ownTickets = await app.request("/api/support/tickets", { headers: owner.h });
  const ownBody = await ownTickets.json() as any;
  assert.equal(ownBody.tickets.find((ticket: any) => ticket.id === ticketId).status, "open");
});

