import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID, generateKeyPairSync, createHash, sign } from "node:crypto";
import { state } from "./lib/state.ts";
import { COMPUTE_LEASE_TOKEN_PATTERN } from "./lib/compute-jobs.ts";

delete process.env.DATABASE_URL;
delete process.env.DB_DRIVER;
const testDatabasePath = path.join(os.tmpdir(), `axyron-compute-runtime-${randomUUID()}.sqlite`);
process.env.DATABASE_PATH = testDatabasePath;
process.on("exit", () => {
  try { fs.unlinkSync(testDatabasePath); } catch {}
});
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
process.env.AXYRON_COMPUTE_ENABLED = "true";
process.env.AXYRON_COMPUTE_WORKER_API_ENABLED = "true";
process.env.AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED = "true";
process.env.AXYRON_COMPUTE_JOBS_ENABLED = "true";
process.env.AXYRON_COMPUTE_ARTIFACTS_ENABLED = "true";
process.env.AXYRON_COMPUTE_USER_JOBS_ENABLED = "true";
process.env.AXYRON_COMPUTE_FREE_QUOTA_ENABLED = "true";
process.env.AXYRON_COMPUTE_FREE_DAILY_JOBS = "2";
process.env.AXYRON_COMPUTE_FREE_MONTHLY_JOBS = "3";
process.env.AXYRON_COMPUTE_CREDITS_ENABLED = "true";
process.env.AXYRON_COMPUTE_CREDENTIAL_TTL_DAYS = "30";
process.env.AXYRON_COMPUTE_LEASE_TTL_SECONDS = "30";

const { app } = await import("./app.ts");
const CONSENT_POLICY_VERSION = "axyron-compute-contributor-v1";
const DOMAIN = "AXYRON-COMPUTE-DEVICE-IDENTITY-V1\n";
const PROTOCOL = "axyron.compute.enrollment.v1";
const TOKEN_PATTERN = /^axc_[A-Za-z0-9_-]{43}$/;

function canonicalJson(value: any): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) => JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

async function authenticatedUser(suffix: string) {
  const email = `compute-runtime-${suffix}-${randomUUID()}@test.local`;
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

async function enrollNode(user: { headers: Record<string, string> }) {
  const challengeResponse = await app.request("/api/compute/enrollment/challenges", { method: "POST", headers: user.headers });
  assert.equal(challengeResponse.status, 201);
  const challengeBody = await challengeResponse.json();
  const proof = makeProof(challengeBody.challenge);
  const enrolled = await app.request("/api/compute/enrollment/enroll", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({
      challengeId: challengeBody.challenge.challengeId,
      proof,
      consentAccepted: true,
      consentPolicyVersion: CONSENT_POLICY_VERSION,
    }),
  });
  assert.equal(enrolled.status, 201);
  return (await enrolled.json()).node.id as string;
}

async function adminUser() {
  const user = await authenticatedUser("admin");
  state.sqlite.prepare("UPDATE users SET role='admin' WHERE id=?").run(user.userId);
  return user;
}

async function transitionNode(admin: { headers: Record<string, string> }, nodeId: string, status: string, reason: string) {
  return app.request(`/api/compute/enrollment/admin/nodes/${nodeId}/status`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ status, reason }),
  });
}

async function approvedNode(label: string) {
  const owner = await authenticatedUser(label);
  const admin = await adminUser();
  const nodeId = await enrollNode(owner);
  assert.equal((await transitionNode(admin, nodeId, "approved", "runtime test approval")).status, 200);
  const issued = await app.request(`/api/compute/nodes/${nodeId}/credentials`, {
    method: "POST",
    headers: owner.headers,
    body: JSON.stringify({ reason: "runtime test" }),
  });
  assert.equal(issued.status, 201);
  const body = await issued.json();
  assert.match(body.credential.token, TOKEN_PATTERN);
  return { owner, admin, nodeId, token: body.credential.token as string };
}

test("worker credentials require approval, rotate atomically and expose no token after issuance", async () => {
  const owner = await authenticatedUser("credential-owner");
  const admin = await adminUser();
  const nodeId = await enrollNode(owner);

  const pending = await app.request(`/api/compute/nodes/${nodeId}/credentials`, {
    method: "POST",
    headers: owner.headers,
    body: JSON.stringify({ reason: "not approved yet" }),
  });
  assert.equal(pending.status, 409);

  assert.equal((await transitionNode(admin, nodeId, "approved", "credential lifecycle approval")).status, 200);

  const first = await app.request(`/api/compute/nodes/${nodeId}/credentials`, {
    method: "POST",
    headers: owner.headers,
    body: JSON.stringify({ reason: "initial issue" }),
  });
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.rotated, false);
  assert.match(firstBody.credential.token, TOKEN_PATTERN);
  assert.equal(firstBody.credential.token.includes(firstBody.credential.tokenPrefix), true);

  const metadata = await app.request(`/api/compute/nodes/${nodeId}/credentials`, { headers: owner.headers });
  assert.equal(metadata.status, 200);
  const metadataBody = await metadata.json();
  assert.equal(metadataBody.credentials.length, 1);
  assert.equal("token" in metadataBody.credentials[0], false);
  assert.equal("tokenHash" in metadataBody.credentials[0], false);

  const second = await app.request(`/api/compute/nodes/${nodeId}/credentials`, {
    method: "POST",
    headers: owner.headers,
    body: JSON.stringify({ reason: "rotation" }),
  });
  assert.equal(second.status, 201);
  const secondBody = await second.json();
  assert.equal(secondBody.rotated, true);

  const oldTokenHeartbeat = await app.request("/api/compute/worker/heartbeat", {
    method: "POST",
    headers: { authorization: `Bearer ${firstBody.credential.token}`, "content-type": "application/json" },
    body: JSON.stringify({ agentVersion: "0.1.0", availableVramMb: 1000, activeJobs: 0, loadPct: 1, state: "idle" }),
  });
  assert.equal(oldTokenHeartbeat.status, 401);

  const heartbeat = await app.request("/api/compute/worker/heartbeat", {
    method: "POST",
    headers: { authorization: `Bearer ${secondBody.credential.token}`, "content-type": "application/json" },
    body: JSON.stringify({ agentVersion: "0.1.0", availableVramMb: 20000, activeJobs: 0, loadPct: 4, state: "idle" }),
  });
  assert.equal(heartbeat.status, 200);
  const heartbeatBody = await heartbeat.json();
  assert.equal(heartbeatBody.executionEnabled, false);

  const capabilities = await app.request("/api/compute/worker/capabilities", {
    method: "POST",
    headers: { authorization: `Bearer ${secondBody.credential.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      agentVersion: "0.1.0",
      os: "linux",
      arch: "x64",
      cpuCores: 8,
      ramMb: 16384,
      gpuCount: 1,
      vramTotalMb: 24576,
      runtimes: ["llama.cpp"],
      report: { gpus: [{ name: "Test GPU", vramMb: 24576 }] },
    }),
  });
  assert.equal(capabilities.status, 200);
  const capabilitiesBody = await capabilities.json();
  assert.equal(capabilitiesBody.verification, "reported_unverified");

  const summary = await app.request("/api/admin/compute/summary", { headers: admin.headers });
  assert.equal(summary.status, 200);
  const summaryBody = await summary.json();
  assert.equal(summaryBody.nodes.approved, 1);
  assert.equal(summaryBody.nodes.online, 1);
  assert.equal(summaryBody.credentials.active, 1);
  assert.equal(summaryBody.capabilities.reported, 1);

  const nodes = await app.request("/api/admin/compute/nodes", { headers: admin.headers });
  assert.equal(nodes.status, 200);
  const nodesBody = await nodes.json();
  const listed = nodesBody.nodes.find((node: any) => node.id === nodeId);
  assert.equal(listed.online, true);
  assert.equal(listed.capabilities.vramTotalMb, 24576);
  assert.deepEqual(listed.capabilities.runtimes, ["llama.cpp"]);

  const detail = await app.request(`/api/admin/compute/nodes/${nodeId}`, { headers: admin.headers });
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.equal(detailBody.heartbeats.length, 1);
  assert.equal(detailBody.credentials.length, 2);
  assert.equal(detailBody.credentials.filter((credential: any) => credential.status === "active").length, 1);
  assert.equal(detailBody.capabilities.report.gpus[0].name, "Test GPU");
  assert.ok(detailBody.credentialEvents.some((event: any) => event.eventType === "rotated"));

  const auditRows = state.sqlite.prepare(
    "SELECT action FROM audit_log WHERE action='admin.request_started' AND target_id LIKE ?",
  ).all(`%/admin/nodes/${nodeId}/status`) as Array<{ action: string }>;
  assert.ok(auditRows.length >= 1, "administrative node transition must be durably audited");

  // Keep later tests independent from this node's global counters.
  assert.equal((await transitionNode(admin, nodeId, "revoked", "test cleanup")).status, 200);
});

test("suspension and revocation invalidate worker access and credentials", async () => {
  const { admin, nodeId, token } = await approvedNode("suspend-owner");

  assert.equal((await transitionNode(admin, nodeId, "suspended", "thermal instability")).status, 200);
  const afterSuspend = await app.request("/api/compute/worker/heartbeat", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ agentVersion: "0.1.0", availableVramMb: 1000, activeJobs: 0, loadPct: 1, state: "idle" }),
  });
  assert.equal(afterSuspend.status, 401);

  const summary = await app.request("/api/admin/compute/summary", { headers: admin.headers });
  const summaryBody = await summary.json();
  assert.equal(summaryBody.credentials.active, 0);

  assert.equal((await transitionNode(admin, nodeId, "approved", "thermal issue resolved")).status, 200);
  const reissued = await app.request(`/api/compute/nodes/${nodeId}/credentials`, {
    method: "POST",
    headers: (await authenticatedUser("unused")).headers,
  });
  assert.equal(reissued.status, 404);

  assert.equal((await transitionNode(admin, nodeId, "revoked", "security incident")).status, 200);
  assert.equal((await transitionNode(admin, nodeId, "approved", "resurrection attempt")).status, 409);
  const afterRevoke = await app.request("/api/compute/worker/status", {
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(afterRevoke.status, 401);
});

test("model registry is fail-closed and only approved licensed models reach the catalogue", async () => {
  const admin = await adminUser();
  const user = await authenticatedUser("catalogue-user");

  const forbidden = await app.request("/api/admin/compute/models", {
    method: "POST",
    headers: user.headers,
    body: JSON.stringify({ id: "forbidden-model", name: "Forbidden", version: "1.0.0", license: "Apache-2.0" }),
  });
  assert.equal(forbidden.status, 403);

  const created = await app.request("/api/admin/compute/models", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      id: "test-model",
      name: "Test Model",
      version: "1.0.0",
      license: "Apache-2.0",
      licenseUrl: "https://example.com/license",
      capabilities: ["chat"],
      runtime: "llama.cpp",
    }),
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.model.status, "pending_review");
  assert.equal(createdBody.model.licenseVerified, false);

  const emptyCatalogue = await app.request("/api/compute/models", { headers: user.headers });
  assert.equal(emptyCatalogue.status, 200);
  assert.equal((await emptyCatalogue.json()).models.length, 0);

  const incompleteApproval = await app.request("/api/admin/compute/models/test-model", {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({ status: "approved", reason: "try without evidence" }),
  });
  assert.equal(incompleteApproval.status, 400);

  const approved = await app.request("/api/admin/compute/models/test-model", {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({
      status: "approved",
      licenseVerified: true,
      licenseEvidence: "License text and redistribution terms reviewed for commercial use.",
      artifactSha256: "a".repeat(64),
      sizeBytes: 123456789,
      contextLength: 4096,
      minVramMb: 8192,
      runtime: "llama.cpp",
      capabilities: ["chat", "completion"],
      reason: "license and artifact verified",
    }),
  });
  assert.equal(approved.status, 200);
  const approvedBody = await approved.json();
  assert.equal(approvedBody.model.status, "approved");
  assert.equal(approvedBody.model.licenseVerified, true);

  const catalogue = await app.request("/api/compute/models", { headers: user.headers });
  const catalogueBody = await catalogue.json();
  assert.equal(catalogueBody.models.length, 1);
  assert.equal(catalogueBody.models[0].id, "test-model");
  assert.equal("licenseEvidence" in catalogueBody.models[0], false);
  assert.equal("approvedByUserId" in catalogueBody.models[0], false);

  const materialChange = await app.request("/api/admin/compute/models/test-model", {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({ artifactSha256: "b".repeat(64), reason: "artifact replaced" }),
  });
  assert.equal(materialChange.status, 200);
  assert.equal((await materialChange.json()).model.status, "pending_review");
  assert.equal((await (await app.request("/api/compute/models", { headers: user.headers })).json()).models.length, 0);

  const reapproved = await app.request("/api/admin/compute/models/test-model", {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({ status: "approved", reason: "replacement artifact verified" }),
  });
  assert.equal(reapproved.status, 200);
  assert.equal((await reapproved.json()).model.status, "approved");

  const disabled = await app.request("/api/admin/compute/models/test-model", {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({ status: "disabled", reason: "license withdrawn" }),
  });
  assert.equal(disabled.status, 200);
  assert.equal((await (await app.request("/api/compute/models", { headers: user.headers })).json()).models.length, 0);

  const adminModels = await app.request("/api/admin/compute/models", { headers: admin.headers });
  assert.equal(adminModels.status, 200);
  const adminModelsBody = await adminModels.json();
  const stored = adminModelsBody.models.find((model: any) => model.id === "test-model");
  assert.equal(stored.status, "disabled");
  assert.equal(stored.licenseEvidence, "License text and redistribution terms reviewed for commercial use.");
});

test("worker authentication rejects missing, malformed and unknown credentials", async () => {
  const anonymous = await app.request("/api/compute/worker/heartbeat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ agentVersion: "0.1.0", availableVramMb: 1, activeJobs: 0, loadPct: 1, state: "idle" }),
  });
  assert.equal(anonymous.status, 401);

  const malformed = await app.request("/api/compute/worker/status", {
    headers: { authorization: "Bearer not-a-compute-token" },
  });
  assert.equal(malformed.status, 401);

  const unknown = await app.request("/api/compute/worker/status", {
    headers: { authorization: `Bearer axc_${"a".repeat(43)}` },
  });
  assert.equal(unknown.status, 401);

  const user = await authenticatedUser("non-admin");
  assert.equal((await app.request("/api/admin/compute/summary", { headers: user.headers })).status, 403);
  assert.equal((await app.request("/api/admin/compute/nodes", { headers: user.headers })).status, 403);

  process.env.AXYRON_COMPUTE_WORKER_API_ENABLED = "false";
  try {
    const disabled = await app.request("/api/compute/worker/status", {
      headers: { authorization: `Bearer axc_${"a".repeat(43)}` },
    });
    assert.equal(disabled.status, 503);
    assert.equal((await disabled.json()).error, "compute_worker_api_disabled");
  } finally {
    process.env.AXYRON_COMPUTE_WORKER_API_ENABLED = "true";
  }

  process.env.AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED = "false";
  try {
    const disabled = await app.request("/api/compute/models", { headers: user.headers });
    assert.equal(disabled.status, 503);
    assert.equal((await disabled.json()).error, "compute_model_registry_disabled");
  } finally {
    process.env.AXYRON_COMPUTE_MODEL_REGISTRY_ENABLED = "true";
  }
});

test("job scheduler leases with fencing, requeues expired leases and cancels safely", async () => {
  const admin = await adminUser();
  const { nodeId, token } = await approvedNode("jobs-owner");

  const capabilities = await app.request("/api/compute/worker/capabilities", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      agentVersion: "0.1.0",
      os: "linux",
      arch: "x64",
      cpuCores: 8,
      ramMb: 16384,
      gpuCount: 1,
      vramTotalMb: 24576,
      runtimes: ["llama.cpp"],
      report: { gpus: [{ name: "Job GPU", vramMb: 24576 }] },
    }),
  });
  assert.equal(capabilities.status, 200);
  const heartbeat = await app.request("/api/compute/worker/heartbeat", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ agentVersion: "0.1.0", availableVramMb: 20000, activeJobs: 0, loadPct: 1, state: "idle" }),
  });
  assert.equal(heartbeat.status, 200);

  const modelId = "job-model";
  const createdModel = await app.request("/api/admin/compute/models", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      id: modelId,
      name: "Job Model",
      version: "1.0.0",
      license: "Apache-2.0",
      licenseUrl: "https://example.com/license",
      capabilities: ["chat"],
      runtime: "llama.cpp",
    }),
  });
  assert.equal(createdModel.status, 201);
  const approvedModel = await app.request(`/api/admin/compute/models/${modelId}`, {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({
      status: "approved",
      licenseVerified: true,
      licenseEvidence: "Reviewed license for commercial inference.",
      artifactSha256: "c".repeat(64),
      sizeBytes: 1_000_000,
      contextLength: 4096,
      minVramMb: 8192,
      runtime: "llama.cpp",
      capabilities: ["chat"],
      reason: "approved for job test",
    }),
  });
  assert.equal(approvedModel.status, 200);

  const workerHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const enqueue = (body: Record<string, unknown>) => app.request("/api/admin/compute/jobs", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify(body),
  });
  const poll = () => app.request("/api/compute/worker/jobs/poll", { method: "POST", headers: workerHeaders });
  const jobPath = (jobId: string, action: string) => `/api/compute/worker/jobs/${jobId}/${action}`;
  const leaseHeaders = (leaseToken: string, fencingToken: number) => ({
    ...workerHeaders,
    "x-compute-lease-token": leaseToken,
    "x-compute-fencing-token": String(fencingToken),
  });

  const first = await enqueue({ modelId, request: { prompt: "hello", maxOutputTokens: 16 }, priority: 5, maxAttempts: 2 });
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  assert.equal(firstBody.job.status, "queued");
  assert.equal("request" in firstBody.job, false);
  assert.equal("result" in firstBody.job, false);

  // The scheduler must not assign work until the exact model artifact has a
  // verified manifest. The queued job stays queued, not failed.
  const blocked = await poll();
  assert.equal(blocked.status, 200);
  assert.equal((await blocked.json()).job, null);

  const artifactResponse = await app.request(`/api/admin/compute/models/${modelId}/artifacts`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      artifactSha256: "c".repeat(64),
      sizeBytes: 1_000_000,
      storageKey: "s3://axyron-models/job-model-1.0.0.gguf",
      metadata: { format: "gguf" },
    }),
  });
  assert.equal(artifactResponse.status, 201);
  const artifactBody = await artifactResponse.json();
  assert.equal(artifactBody.artifact.status, "pending_review");
  const verifyResponse = await app.request(`/api/admin/compute/artifacts/${artifactBody.artifact.id}/verify`, {
    method: "POST",
    headers: admin.headers,
  });
  assert.equal(verifyResponse.status, 200);
  assert.equal((await verifyResponse.json()).artifact.status, "verified");

  const lease = await poll();
  assert.equal(lease.status, 200);
  const leaseBody = await lease.json();
  assert.equal(leaseBody.job.id, firstBody.job.id);
  assert.equal(leaseBody.job.status, "leased");
  assert.equal(leaseBody.job.request.prompt, "hello");
  assert.equal(leaseBody.job.artifact.sha256, "c".repeat(64));
  assert.equal(leaseBody.job.artifact.sizeBytes, 1_000_000);
  assert.equal(leaseBody.job.artifact.storageKey, "s3://axyron-models/job-model-1.0.0.gguf");
  const leaseToken = leaseBody.leaseToken as string;
  const fencingToken = leaseBody.fencingToken as number;
  assert.ok(COMPUTE_LEASE_TOKEN_PATTERN.test(leaseToken));
  assert.ok(Number.isInteger(fencingToken) && fencingToken >= 1);

  const renewed = await app.request(jobPath(firstBody.job.id, "heartbeat"), {
    method: "POST",
    headers: leaseHeaders(leaseToken, fencingToken),
    body: JSON.stringify({ state: "running" }),
  });
  assert.equal(renewed.status, 200);
  assert.equal((await renewed.json()).status, "running");

  const wrongFencing = await app.request(jobPath(firstBody.job.id, "result"), {
    method: "POST",
    headers: leaseHeaders(leaseToken, fencingToken + 1),
    body: JSON.stringify({ result: { text: "wrong" } }),
  });
  assert.equal(wrongFencing.status, 409);
  assert.equal((await wrongFencing.json()).error, "compute_job_lease_invalid");

  const completed = await app.request(jobPath(firstBody.job.id, "result"), {
    method: "POST",
    headers: leaseHeaders(leaseToken, fencingToken),
    body: JSON.stringify({ result: { text: "ok" }, metrics: { tokens: 3 } }),
  });
  assert.equal(completed.status, 200);
  const completedBody = await completed.json();
  assert.equal(completedBody.status, "succeeded");
  assert.equal(completedBody.idempotent, false);

  const duplicate = await app.request(jobPath(firstBody.job.id, "result"), {
    method: "POST",
    headers: leaseHeaders(leaseToken, fencingToken),
    body: JSON.stringify({ result: { text: "ok" } }),
  });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).idempotent, true);

  const idempotencyBody = { modelId, request: { prompt: "idem" }, idempotencyKey: "idem-abc" };
  const firstIdempotent = await enqueue(idempotencyBody);
  assert.equal(firstIdempotent.status, 201);
  const firstIdempotentBody = await firstIdempotent.json();
  const secondIdempotent = await enqueue(idempotencyBody);
  assert.equal(secondIdempotent.status, 200);
  const secondIdempotentBody = await secondIdempotent.json();
  assert.equal(secondIdempotentBody.idempotent, true);
  assert.equal(secondIdempotentBody.job.id, firstIdempotentBody.job.id);
  const cancelledIdempotent = await app.request(`/api/admin/compute/jobs/${firstIdempotentBody.job.id}/cancel`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "idempotency cleanup" }),
  });
  assert.equal(cancelledIdempotent.status, 200);

  const expiring = await enqueue({ modelId, request: { prompt: "expire" }, maxAttempts: 2 });
  const expiringBody = await expiring.json();
  const expiredLease = await poll();
  const expiredLeaseBody = await expiredLease.json();
  assert.equal(expiredLeaseBody.job.id, expiringBody.job.id);
  const expiredLeaseToken = expiredLeaseBody.leaseToken as string;
  const expiredFencing = expiredLeaseBody.fencingToken as number;
  state.sqlite.prepare("UPDATE compute_jobs SET lease_expires_at_ms=? WHERE id=?").run(Date.now() - 1_000, expiringBody.job.id);

  const reclaimed = await poll();
  assert.equal(reclaimed.status, 200);
  const reclaimedBody = await reclaimed.json();
  assert.equal(reclaimedBody.job.id, expiringBody.job.id);
  assert.ok(reclaimedBody.fencingToken > expiredFencing);
  assert.equal(reclaimedBody.job.attempts, 2);

  const staleResult = await app.request(jobPath(expiringBody.job.id, "result"), {
    method: "POST",
    headers: leaseHeaders(expiredLeaseToken, expiredFencing),
    body: JSON.stringify({ result: { text: "stale" } }),
  });
  assert.equal(staleResult.status, 409);
  const freshResult = await app.request(jobPath(expiringBody.job.id, "result"), {
    method: "POST",
    headers: leaseHeaders(reclaimedBody.leaseToken, reclaimedBody.fencingToken),
    body: JSON.stringify({ result: { text: "fresh" } }),
  });
  assert.equal(freshResult.status, 200);

  const cancellable = await enqueue({ modelId, request: { prompt: "cancel" } });
  const cancellableBody = await cancellable.json();
  const cancellableLease = await poll();
  const cancellableLeaseBody = await cancellableLease.json();
  const cancelled = await app.request(`/api/admin/compute/jobs/${cancellableBody.job.id}/cancel`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "admin cancelled" }),
  });
  assert.equal(cancelled.status, 200);
  const lateResult = await app.request(jobPath(cancellableBody.job.id, "result"), {
    method: "POST",
    headers: leaseHeaders(cancellableLeaseBody.leaseToken, cancellableLeaseBody.fencingToken),
    body: JSON.stringify({ result: { text: "late" } }),
  });
  assert.equal(lateResult.status, 409);
  assert.equal((await lateResult.json()).error, "compute_job_terminal");

  const detail = await app.request(`/api/admin/compute/jobs/${firstBody.job.id}`, { headers: admin.headers });
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.equal(detailBody.job.status, "succeeded");
  assert.equal("request" in detailBody.job, false);
  assert.equal("result" in detailBody.job, false);
  assert.ok(detailBody.events.some((event: any) => event.eventType === "succeeded"));

  const summary = await app.request("/api/admin/compute/summary", { headers: admin.headers });
  assert.equal(summary.status, 200);
  const summaryBody = await summary.json();
  assert.ok(summaryBody.jobs.total >= 4);
  assert.equal(summaryBody.artifacts.verified, 1);
  assert.equal(summaryBody.artifacts.artifactsEnabled, true);

  process.env.AXYRON_COMPUTE_ARTIFACTS_ENABLED = "false";
  try {
    const disabledArtifacts = await app.request("/api/admin/compute/artifacts", { headers: admin.headers });
    assert.equal(disabledArtifacts.status, 503);
    assert.equal((await disabledArtifacts.json()).error, "compute_artifacts_disabled");
  } finally {
    process.env.AXYRON_COMPUTE_ARTIFACTS_ENABLED = "true";
  }

  process.env.AXYRON_COMPUTE_JOBS_ENABLED = "false";
  try {
    const disabledEnqueue = await enqueue({ modelId, request: { prompt: "nope" } });
    assert.equal(disabledEnqueue.status, 503);
    assert.equal((await disabledEnqueue.json()).error, "compute_jobs_disabled");
    const disabledPoll = await poll();
    assert.equal(disabledPoll.status, 503);
  } finally {
    process.env.AXYRON_COMPUTE_JOBS_ENABLED = "true";
  }
});

test("free plan quotas gate user enqueue and release on cancellation", async () => {
  const admin = await adminUser();
  const user = await authenticatedUser("quota");
  const modelId = "quota-model";

  const createdModel = await app.request("/api/admin/compute/models", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      id: modelId,
      name: "Quota Model",
      version: "1.0.0",
      license: "Apache-2.0",
      licenseUrl: "https://example.com/license",
      capabilities: ["chat"],
      runtime: "llama.cpp",
    }),
  });
  assert.equal(createdModel.status, 201);
  const approvedModel = await app.request(`/api/admin/compute/models/${modelId}`, {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({
      status: "approved",
      licenseVerified: true,
      licenseEvidence: "Reviewed license for Free quota test.",
      artifactSha256: "e".repeat(64),
      sizeBytes: 2_000_000,
      contextLength: 4096,
      minVramMb: 1024,
      runtime: "llama.cpp",
      capabilities: ["chat"],
      reason: "approved for quota test",
    }),
  });
  assert.equal(approvedModel.status, 200);
  const artifactResponse = await app.request(`/api/admin/compute/models/${modelId}/artifacts`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      artifactSha256: "e".repeat(64),
      sizeBytes: 2_000_000,
      storageKey: "s3://axyron-models/quota-model-1.0.0.gguf",
    }),
  });
  assert.equal(artifactResponse.status, 201);
  const artifactBody = await artifactResponse.json();
  const verifyResponse = await app.request(`/api/admin/compute/artifacts/${artifactBody.artifact.id}/verify`, {
    method: "POST",
    headers: admin.headers,
  });
  assert.equal(verifyResponse.status, 200);

  const quota = (who: { headers: Record<string, string> }) =>
    app.request("/api/compute/jobs/quota", { headers: who.headers });
  const enqueueAs = (who: { headers: Record<string, string> }, body: Record<string, unknown>) =>
    app.request("/api/compute/jobs", {
      method: "POST",
      headers: who.headers,
      body: JSON.stringify(body),
    });

  const initial = await quota(user);
  assert.equal(initial.status, 200);
  const initialBody = await initial.json();
  assert.equal(initialBody.plan, "free");
  assert.equal(initialBody.quota.enabled, true);
  assert.equal(initialBody.quota.daily.limit, 2);
  assert.equal(initialBody.quota.monthly.limit, 3);
  assert.equal(initialBody.quota.daily.remaining, 2);
  assert.equal(initialBody.quota.monthly.remaining, 3);

  const idempotentBody = { modelId, request: { prompt: "quota" }, idempotencyKey: "quota-idem" };
  const first = await enqueueAs(user, idempotentBody);
  assert.equal(first.status, 201);
  const firstBody = await first.json();
  const replay = await enqueueAs(user, idempotentBody);
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.equal(replayBody.idempotent, true);
  assert.equal(replayBody.job.id, firstBody.job.id);

  const second = await enqueueAs(user, { modelId, request: { prompt: "quota-2" } });
  assert.equal(second.status, 201);
  const secondBody = await second.json();

  const blocked = await enqueueAs(user, { modelId, request: { prompt: "quota-3" } });
  assert.equal(blocked.status, 429);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.error, "compute_free_quota_exceeded");
  assert.equal(blockedBody.window, "daily");

  const exhausted = await quota(user);
  const exhaustedBody = await exhausted.json();
  assert.equal(exhaustedBody.quota.exhausted, true);
  assert.equal(exhaustedBody.quota.exhaustedWindow, "daily");
  assert.equal(exhaustedBody.quota.daily.reserved, 2);
  assert.equal(exhaustedBody.quota.daily.remaining, 0);
  assert.equal(exhaustedBody.quota.monthly.reserved, 2);
  assert.equal(exhaustedBody.quota.monthly.remaining, 1);

  const cancelled = await app.request(`/api/admin/compute/jobs/${firstBody.job.id}/cancel`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "quota release test" }),
  });
  assert.equal(cancelled.status, 200);

  const afterRelease = await quota(user);
  const afterReleaseBody = await afterRelease.json();
  assert.equal(afterReleaseBody.quota.daily.reserved, 1);
  assert.equal(afterReleaseBody.quota.daily.remaining, 1);
  assert.equal(afterReleaseBody.quota.exhausted, false);

  const third = await enqueueAs(user, { modelId, request: { prompt: "quota-3" } });
  assert.equal(third.status, 201);
  const thirdBody = await third.json();

  process.env.AXYRON_COMPUTE_FREE_DAILY_JOBS = "5";
  process.env.AXYRON_COMPUTE_FREE_MONTHLY_JOBS = "2";
  try {
    const monthlyUser = await authenticatedUser("quota-monthly");
    const monthlyFirst = await enqueueAs(monthlyUser, { modelId, request: { prompt: "monthly-1" } });
    assert.equal(monthlyFirst.status, 201);
    const monthlySecond = await enqueueAs(monthlyUser, { modelId, request: { prompt: "monthly-2" } });
    assert.equal(monthlySecond.status, 201);
    const monthlyBlocked = await enqueueAs(monthlyUser, { modelId, request: { prompt: "monthly-3" } });
    assert.equal(monthlyBlocked.status, 429);
    const monthlyBlockedBody = await monthlyBlocked.json();
    assert.equal(monthlyBlockedBody.error, "compute_free_quota_exceeded");
    assert.equal(monthlyBlockedBody.window, "monthly");
    const monthlyStatus = await (await quota(monthlyUser)).json();
    assert.equal(monthlyStatus.quota.daily.reserved, 2);
    assert.equal(monthlyStatus.quota.monthly.reserved, 2);
    assert.equal(monthlyStatus.quota.exhaustedWindow, "monthly");
  } finally {
    process.env.AXYRON_COMPUTE_FREE_DAILY_JOBS = "2";
    process.env.AXYRON_COMPUTE_FREE_MONTHLY_JOBS = "3";
  }

  process.env.AXYRON_COMPUTE_FREE_QUOTA_ENABLED = "false";
  try {
    const disabledUser = await authenticatedUser("quota-disabled");
    const disabledStatus = await (await quota(disabledUser)).json();
    assert.equal(disabledStatus.quota.enabled, false);
    assert.equal(disabledStatus.quota.daily, null);
    const disabledEnqueue = await enqueueAs(disabledUser, { modelId, request: { prompt: "disabled" } });
    assert.equal(disabledEnqueue.status, 503);
    assert.equal((await disabledEnqueue.json()).error, "compute_free_quota_disabled");
  } finally {
    process.env.AXYRON_COMPUTE_FREE_QUOTA_ENABLED = "true";
  }

  const ownJob = await app.request(`/api/compute/jobs/${secondBody.job.id}`, { headers: user.headers });
  assert.equal(ownJob.status, 200);
  const ownJobBody = await ownJob.json();
  assert.equal(ownJobBody.job.userId, user.userId);
  assert.equal("request" in ownJobBody.job, false);
  assert.equal("result" in ownJobBody.job, false);

  const otherUser = await authenticatedUser("quota-other");
  const foreignJob = await app.request(`/api/compute/jobs/${thirdBody.job.id}`, { headers: otherUser.headers });
  assert.equal(foreignJob.status, 404);
});

test("compute credits reward only succeeded jobs, settle once and reverse safely", async () => {
  const { owner, admin, nodeId, token } = await approvedNode("credits-owner");
  const workerHeaders = { authorization: `Bearer ${token}`, "content-type": "application/json" };

  const capabilities = await app.request("/api/compute/worker/capabilities", {
    method: "POST",
    headers: workerHeaders,
    body: JSON.stringify({
      agentVersion: "0.1.0",
      os: "linux",
      arch: "x64",
      cpuCores: 8,
      ramMb: 16384,
      gpuCount: 1,
      vramTotalMb: 24576,
      runtimes: ["vllm"],
      report: { gpus: [{ name: "Credits GPU", vramMb: 24576 }] },
    }),
  });
  assert.equal(capabilities.status, 200);
  const heartbeat = await app.request("/api/compute/worker/heartbeat", {
    method: "POST",
    headers: workerHeaders,
    body: JSON.stringify({ agentVersion: "0.1.0", availableVramMb: 20000, activeJobs: 0, loadPct: 1, state: "idle" }),
  });
  assert.equal(heartbeat.status, 200);

  const modelId = "credit-model";
  const createdModel = await app.request("/api/admin/compute/models", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      id: modelId,
      name: "Credit Model",
      version: "1.0.0",
      license: "Apache-2.0",
      licenseUrl: "https://example.com/license",
      capabilities: ["chat"],
      runtime: "vllm",
    }),
  });
  assert.equal(createdModel.status, 201);
  const approvedModel = await app.request(`/api/admin/compute/models/${modelId}`, {
    method: "PATCH",
    headers: admin.headers,
    body: JSON.stringify({
      status: "approved",
      licenseVerified: true,
      licenseEvidence: "Reviewed license for compute credit test.",
      artifactSha256: "f".repeat(64),
      sizeBytes: 2_000_000,
      contextLength: 4096,
      minVramMb: 8192,
      runtime: "vllm",
      capabilities: ["chat"],
      reason: "approved for compute credits test",
    }),
  });
  assert.equal(approvedModel.status, 200);
  const artifactResponse = await app.request(`/api/admin/compute/models/${modelId}/artifacts`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({
      artifactSha256: "f".repeat(64),
      sizeBytes: 2_000_000,
      storageKey: "s3://axyron-models/credit-model-1.0.0.gguf",
    }),
  });
  assert.equal(artifactResponse.status, 201);
  const artifactBody = await artifactResponse.json();
  const verifyArtifact = await app.request(`/api/admin/compute/artifacts/${artifactBody.artifact.id}/verify`, {
    method: "POST",
    headers: admin.headers,
  });
  assert.equal(verifyArtifact.status, 200);

  const enqueue = (prompt: string) => app.request("/api/admin/compute/jobs", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ modelId, request: { prompt } }),
  });
  const poll = () => app.request("/api/compute/worker/jobs/poll", { method: "POST", headers: workerHeaders });
  const complete = async (jobId: string, leaseBody: any) => app.request(`/api/compute/worker/jobs/${jobId}/result`, {
    method: "POST",
    headers: {
      ...workerHeaders,
      "x-compute-lease-token": leaseBody.leaseToken,
      "x-compute-fencing-token": String(leaseBody.fencingToken),
    },
    body: JSON.stringify({ result: { text: "ok" } }),
  });
  const succeed = async (prompt: string) => {
    const queued = await enqueue(prompt);
    assert.equal(queued.status, 201);
    const jobId = (await queued.json()).job.id as string;
    const leased = await poll();
    assert.equal(leased.status, 200);
    const leaseBody = await leased.json();
    assert.equal(leaseBody.job.id, jobId);
    const completed = await complete(jobId, leaseBody);
    assert.equal(completed.status, 200);
    return jobId;
  };

  const pending = await enqueue("not-finished");
  assert.equal(pending.status, 201);
  const pendingId = (await pending.json()).job.id as string;
  const premature = await app.request("/api/admin/compute/rewards", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ jobId: pendingId, amount: 100, reason: "must be rejected" }),
  });
  assert.equal(premature.status, 409);
  assert.equal((await premature.json()).error, "compute_reward_job_not_verified");
  const cancelledPending = await app.request(`/api/admin/compute/jobs/${pendingId}/cancel`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "premature reward cleanup" }),
  });
  assert.equal(cancelledPending.status, 200);

  const firstJobId = await succeed("credit-one");
  const firstRewardBody = { jobId: firstJobId, amount: 100, reason: "verified compute reward", idempotencyKey: "credit-reward-1" };
  const firstRewardResponse = await app.request("/api/admin/compute/rewards", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify(firstRewardBody),
  });
  assert.equal(firstRewardResponse.status, 201);
  const firstReward = (await firstRewardResponse.json()).reward;
  assert.equal(firstReward.status, "pending");
  assert.equal(firstReward.amount, 100);
  assert.equal(firstReward.userId, owner.userId);
  assert.equal(firstReward.nodeId, nodeId);

  const replayReward = await app.request("/api/admin/compute/rewards", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify(firstRewardBody),
  });
  assert.equal(replayReward.status, 200);
  const replayRewardBody = await replayReward.json();
  assert.equal(replayRewardBody.idempotent, true);
  assert.equal(replayRewardBody.reward.id, firstReward.id);

  const conflictingReward = await app.request("/api/admin/compute/rewards", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ jobId: firstJobId, amount: 101, reason: "different payload" }),
  });
  assert.equal(conflictingReward.status, 409);
  assert.equal((await conflictingReward.json()).error, "compute_reward_conflict");

  const pendingList = await app.request("/api/admin/compute/rewards?status=pending", { headers: admin.headers });
  assert.equal(pendingList.status, 200);
  const pendingListBody = await pendingList.json();
  assert.ok(pendingListBody.rewards.some((reward: any) => reward.id === firstReward.id));

  const creditedResponse = await app.request(`/api/admin/compute/rewards/${firstReward.id}/credit`, {
    method: "POST",
    headers: admin.headers,
  });
  assert.equal(creditedResponse.status, 200);
  const credited = (await creditedResponse.json()).reward;
  assert.equal(credited.status, "credited");
  const replayCredit = await app.request(`/api/admin/compute/rewards/${firstReward.id}/credit`, {
    method: "POST",
    headers: admin.headers,
  });
  assert.equal(replayCredit.status, 200);
  assert.equal((await replayCredit.json()).idempotent, true);

  const ownerCredits = await app.request("/api/compute/credits", { headers: owner.headers });
  assert.equal(ownerCredits.status, 200);
  const ownerCreditsBody = await ownerCredits.json();
  assert.equal(ownerCreditsBody.credits.balance, 100);
  assert.equal(ownerCreditsBody.credits.ledger.length, 1);
  assert.equal(ownerCreditsBody.credits.ledger[0].entryType, "reward");
  assert.equal(ownerCreditsBody.credits.ledger[0].amount, 100);
  assert.equal("createdByUserId" in ownerCreditsBody.credits.rewards[0], false);
  assert.equal("reviewedByUserId" in ownerCreditsBody.credits.rewards[0], false);
  assert.equal("jobId" in ownerCreditsBody.credits.rewards[0], false);
  assert.equal("nodeId" in ownerCreditsBody.credits.rewards[0], false);
  assert.equal("jobId" in ownerCreditsBody.credits.ledger[0], false);
  assert.equal("nodeId" in ownerCreditsBody.credits.ledger[0], false);

  const summaryAfterCredit = await app.request("/api/admin/compute/summary", { headers: admin.headers });
  assert.equal(summaryAfterCredit.status, 200);
  const summaryAfterCreditBody = await summaryAfterCredit.json();
  assert.equal(summaryAfterCreditBody.credits.enabled, true);
  assert.equal(summaryAfterCreditBody.credits.rewards.credited.count, 1);
  assert.equal(summaryAfterCreditBody.credits.accounts.totalBalance, 100);
  assert.equal(summaryAfterCreditBody.credits.ledger.reward.count, 1);

  const reversedResponse = await app.request(`/api/admin/compute/rewards/${firstReward.id}/reverse`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "fraudulent result" }),
  });
  assert.equal(reversedResponse.status, 200);
  assert.equal((await reversedResponse.json()).reward.status, "reversed");
  const replayReverse = await app.request(`/api/admin/compute/rewards/${firstReward.id}/reverse`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "fraudulent result" }),
  });
  assert.equal(replayReverse.status, 200);
  assert.equal((await replayReverse.json()).idempotent, true);

  const creditAfterReverse = await app.request(`/api/admin/compute/rewards/${firstReward.id}/credit`, {
    method: "POST",
    headers: admin.headers,
  });
  assert.equal(creditAfterReverse.status, 409);
  assert.equal((await creditAfterReverse.json()).error, "compute_reward_invalid_state");

  const secondJobId = await succeed("credit-two");
  const secondRewardResponse = await app.request("/api/admin/compute/rewards", {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ jobId: secondJobId, amount: 50, reason: "candidate reward", idempotencyKey: "" }),
  });
  assert.equal(secondRewardResponse.status, 201);
  const secondReward = (await secondRewardResponse.json()).reward;
  const rejectedResponse = await app.request(`/api/admin/compute/rewards/${secondReward.id}/reject`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "not eligible" }),
  });
  assert.equal(rejectedResponse.status, 200);
  assert.equal((await rejectedResponse.json()).reward.status, "rejected");
  const replayReject = await app.request(`/api/admin/compute/rewards/${secondReward.id}/reject`, {
    method: "POST",
    headers: admin.headers,
    body: JSON.stringify({ reason: "not eligible" }),
  });
  assert.equal(replayReject.status, 200);
  assert.equal((await replayReject.json()).idempotent, true);

  const ownerCreditsAfter = await app.request("/api/compute/credits", { headers: owner.headers });
  const ownerCreditsAfterBody = await ownerCreditsAfter.json();
  assert.equal(ownerCreditsAfterBody.credits.balance, 0);
  assert.equal(ownerCreditsAfterBody.credits.ledger.length, 2);
  assert.equal(ownerCreditsAfterBody.credits.ledger.filter((entry: any) => entry.entryType === "reversal").length, 1);
  assert.equal(ownerCreditsAfterBody.credits.rewards.length, 2);

  const summaryFinal = await app.request("/api/admin/compute/summary", { headers: admin.headers });
  const summaryFinalBody = await summaryFinal.json();
  assert.equal(summaryFinalBody.credits.accounts.totalBalance, 0);
  assert.equal(summaryFinalBody.credits.rewards.reversed.count, 1);
  assert.equal(summaryFinalBody.credits.rewards.rejected.count, 1);
  assert.equal(summaryFinalBody.credits.ledger.reversal.count, 1);

  process.env.AXYRON_COMPUTE_CREDITS_ENABLED = "false";
  try {
    const disabledCredits = await app.request("/api/compute/credits", { headers: owner.headers });
    assert.equal(disabledCredits.status, 503);
    assert.equal((await disabledCredits.json()).error, "compute_credits_disabled");
    const disabledReward = await app.request("/api/admin/compute/rewards", {
      method: "POST",
      headers: admin.headers,
      body: JSON.stringify({ jobId: secondJobId, amount: 1, reason: "disabled" }),
    });
    assert.equal(disabledReward.status, 503);
    assert.equal((await disabledReward.json()).error, "compute_credits_disabled");
  } finally {
    process.env.AXYRON_COMPUTE_CREDITS_ENABLED = "true";
  }
});
