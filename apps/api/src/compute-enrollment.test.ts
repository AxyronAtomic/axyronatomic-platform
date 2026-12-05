import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, generateKeyPairSync, createHash, sign } from "node:crypto";
import { state } from "./lib/state.ts";

process.env.DATABASE_PATH = `/tmp/opencode/axyron-compute-enrollment-${randomUUID()}.sqlite`;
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

const { app } = await import("./app.ts");
const CONSENT_POLICY_VERSION = "axyron-compute-contributor-v1";
const DOMAIN = "AXYRON-COMPUTE-DEVICE-IDENTITY-V1\n";
const PROTOCOL = "axyron.compute.enrollment.v1";

function canonicalJson(value: any): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

async function authenticatedUser(suffix: string) {
  const email = `compute-${suffix}-${randomUUID()}@test.local`;
  const registration = await (await app.request("/api/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123", acceptTerms: true }),
  })).json();
  assert.equal(typeof registration.emailVerification?.devToken, "string");
  await app.request("/api/auth/verify-email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: registration.emailVerification.devToken }),
  });
  const login = await (await app.request("/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "password123" }),
  })).json();
  return { userId: login.user.id, headers: { authorization: `Bearer ${login.token}`, "content-type": "application/json" } };
}

function makeProof(challenge: any) {
  const pair = generateKeyPairSync("ed25519");
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" }).toString();
  const fingerprint = createHash("sha256").update(pair.publicKey.export({ type: "spki", format: "der" })).digest("hex");
  const payload = {
    protocol: PROTOCOL,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    audience: challenge.audience,
    deviceFingerprintSha256: fingerprint,
    consentAccepted: true,
    consentPolicyVersion: CONSENT_POLICY_VERSION,
  };
  const signatureBase64Url = sign(null, Buffer.from(DOMAIN + canonicalJson(payload)), pair.privateKey).toString("base64url");
  return {
    protocol: PROTOCOL,
    challengeId: challenge.challengeId,
    publicKeyPem,
    deviceFingerprintSha256: fingerprint,
    signatureBase64Url,
    consentAccepted: true,
    consentPolicyVersion: CONSENT_POLICY_VERSION,
  };
}

test("compute enrollment requires authentication and explicit account-owner consent", async () => {
  const anonymous = await app.request("/api/compute/enrollment/challenges", { method: "POST" });
  assert.equal(anonymous.status, 401);
  const user = await authenticatedUser("consent");
  const challengeResponse = await app.request("/api/compute/enrollment/challenges", { method: "POST", headers: user.headers });
  assert.equal(challengeResponse.status, 201);
  const challengeBody = await challengeResponse.json();
  assert.equal(challengeBody.consentPolicyVersion, CONSENT_POLICY_VERSION);
  const proof = makeProof(challengeBody.challenge);
  const denied = await app.request("/api/compute/enrollment/enroll", {
    method: "POST", headers: user.headers,
    body: JSON.stringify({ challengeId: challengeBody.challenge.challengeId, proof, consentAccepted: false, consentPolicyVersion: CONSENT_POLICY_VERSION }),
  });
  assert.equal(denied.status, 400);
});

test("compute enrollment consumes a challenge once, stores a pending node, and supports owner revocation", async () => {
  const user = await authenticatedUser("lifecycle");
  const challengeResponse = await app.request("/api/compute/enrollment/challenges", { method: "POST", headers: user.headers });
  assert.equal(challengeResponse.status, 201);
  const challengeBody = await challengeResponse.json();
  const proof = makeProof(challengeBody.challenge);
  const payload = {
    challengeId: challengeBody.challenge.challengeId,
    proof,
    consentAccepted: true,
    consentPolicyVersion: CONSENT_POLICY_VERSION,
  };
  const enrolled = await app.request("/api/compute/enrollment/enroll", {
    method: "POST", headers: user.headers, body: JSON.stringify(payload),
  });
  assert.equal(enrolled.status, 201);
  const enrolledBody = await enrolled.json();
  assert.equal(enrolledBody.node.status, "pending");
  assert.equal(enrolledBody.node.fingerprintSha256, proof.deviceFingerprintSha256);

  const replay = await app.request("/api/compute/enrollment/enroll", {
    method: "POST", headers: user.headers, body: JSON.stringify(payload),
  });
  assert.equal(replay.status, 409);

  const listed = await app.request("/api/compute/enrollment/nodes", { headers: user.headers });
  assert.equal(listed.status, 200);
  const listedBody = await listed.json();
  assert.equal(listedBody.nodes.length, 1);
  assert.equal(listedBody.nodes[0].status, "pending");
  assert.equal("publicKeyPem" in listedBody.nodes[0], false);

  const revoked = await app.request(`/api/compute/enrollment/nodes/${enrolledBody.node.id}/revoke`, {
    method: "POST", headers: user.headers, body: JSON.stringify({ reason: "owner_requested" }),
  });
  assert.equal(revoked.status, 200);
  const afterRevoke = await app.request("/api/compute/enrollment/nodes", { headers: user.headers });
  const afterRevokeBody = await afterRevoke.json();
  assert.equal(afterRevokeBody.nodes[0].status, "revoked");
});

test("compute node administration enforces role and valid approval, suspension and revocation transitions", async () => {
  const owner = await authenticatedUser("admin-lifecycle-owner");
  const adminUser = await authenticatedUser("admin-lifecycle-operator");
  const denied = await app.request("/api/compute/enrollment/admin/nodes/00000000-0000-4000-8000-000000000001/status", {
    method: "POST", headers: owner.headers, body: JSON.stringify({ status: "approved", reason: "reviewed hardware" }),
  });
  assert.equal(denied.status, 403);
  state.sqlite.prepare("UPDATE users SET role='admin' WHERE id=?").run(adminUser.userId);
  const challengeResponse = await app.request("/api/compute/enrollment/challenges", { method: "POST", headers: owner.headers });
  const challengeBody = await challengeResponse.json();
  const proof = makeProof(challengeBody.challenge);
  const enrolled = await app.request("/api/compute/enrollment/enroll", {
    method: "POST", headers: owner.headers, body: JSON.stringify({
      challengeId: challengeBody.challenge.challengeId, proof, consentAccepted: true, consentPolicyVersion: CONSENT_POLICY_VERSION,
    }),
  });
  assert.equal(enrolled.status, 201);
  const nodeId = (await enrolled.json()).node.id;
  const transition = async (status: string, reason: string) => app.request(`/api/compute/enrollment/admin/nodes/${nodeId}/status`, {
    method: "POST", headers: adminUser.headers, body: JSON.stringify({ status, reason }),
  });
  assert.equal((await transition("approved", "hardware reviewed")).status, 200);
  assert.equal((await transition("suspended", "thermal instability")).status, 200);
  assert.equal((await transition("revoked", "security incident")).status, 200);
  assert.equal((await transition("approved", "attempt resurrection")).status, 409);
  const listed = await app.request("/api/compute/enrollment/nodes", { headers: owner.headers });
  const nodes = await listed.json();
  assert.equal(nodes.nodes[0].status, "revoked");
  const events = state.sqlite.prepare("SELECT event_type,reason FROM compute_node_events WHERE node_id=? ORDER BY created_at_ms").all(nodeId) as Array<{event_type:string;reason:string}>;
  assert.deepEqual(events.map((event) => event.event_type), ["enrolled", "approved", "suspended", "revoked"]);
});
test("compute enrollment cannot be claimed by a different account", async () => {
  const owner = await authenticatedUser("owner");
  const other = await authenticatedUser("other");
  const challengeResponse = await app.request("/api/compute/enrollment/challenges", { method: "POST", headers: owner.headers });
  const challengeBody = await challengeResponse.json();
  const proof = makeProof(challengeBody.challenge);
  const result = await app.request("/api/compute/enrollment/enroll", {
    method: "POST", headers: other.headers,
    body: JSON.stringify({ challengeId: challengeBody.challenge.challengeId, proof, consentAccepted: true, consentPolicyVersion: CONSENT_POLICY_VERSION }),
  });
  assert.equal(result.status, 409);
});
