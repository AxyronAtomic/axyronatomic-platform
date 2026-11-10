import test from "node:test";
import assert from "node:assert/strict";
import { DryRunAdapter, GpuOrchestrator, ModalAdapter, RunpodAdapter } from "./index.ts";

const req = { userId: "u", modelRef: "axyron-atomic-2", modelSha256: "a".repeat(64), prompt: "hi", maxTokens: 64 };
const modelPolicy = { authorizedModelRef: "axyron-atomic-2", authorizedModelSha256: "a".repeat(64) };

test("blocks when no compatible provider", async () => {
  const o = new GpuOrchestrator([new DryRunAdapter("runpod"), new ModalAdapter({})], { operationalCreditBudget: 100, allowPaidExecution: false, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "not_configured");
});

test("blocks paid execution without authorization", async () => {
  const o = new GpuOrchestrator([{ name: "modal", quote: async () => ({ provider: "modal", compatible: true, estimatedCredits: 5, estimatedSeconds: 10 }), start: async () => ({ providerJobId: "x" }), cancel: async () => {} }], { operationalCreditBudget: 100, allowPaidExecution: false, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "paid_execution_not_authorized");
});

test("blocks over operational budget", async () => {
  const o = new GpuOrchestrator([{ name: "runpod", quote: async () => ({ provider: "runpod", compatible: true, estimatedCredits: 50, estimatedSeconds: 10 }), start: async () => ({ providerJobId: "x" }), cancel: async () => {} }], { operationalCreditBudget: 10, allowPaidExecution: true, ...modelPolicy });
  const r = await o.run(req, 100);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "over_operational_budget");
});

test("modal adapter incompatible until endpoint configured", async () => {
  const q = await new ModalAdapter({}).quote(req);
  assert.equal(q.compatible, false);
  assert.match(q.reason || "", /modal_endpoint_not_configured/);
});

test("runpod adapter incompatible until configured", async () => {
  const q = await new RunpodAdapter({}).quote(req);
  assert.equal(q.compatible, false);
});

test("validates excessive max tokens", async () => {
  const o = new GpuOrchestrator([new DryRunAdapter("modal")], { operationalCreditBudget: 100, allowPaidExecution: false, maxTokens: 128, ...modelPolicy });
  const r = await o.run({ ...req, maxTokens: 9999 }, 10);
  assert.equal(r.status, "blocked");
});

import { normalizeProviderStatus } from "./index.ts";

test("normalizes provider lifecycle states safely", async () => {
  const adapter = { name: "runpod" as const, quote: async ()=>({provider:"runpod" as const,compatible:true,estimatedCredits:1,estimatedSeconds:1}), start: async()=>({providerJobId:"x"}), cancel: async()=>{}, getStatus: async()=>({ status: "COMPLETED", output: { text: "ok" } }) };
  const s = await normalizeProviderStatus(adapter as any, "x");
  assert.equal(s.lifecycle, "succeeded");
  const u = await normalizeProviderStatus(undefined, undefined);
  assert.equal(u.lifecycle, "unknown");
});


test("fails closed without an authorized immutable model artifact", async () => {
  const adapter = { name: "runpod" as const, quote: async () => ({ provider: "runpod" as const, compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }), start: async () => ({ providerJobId: "should-not-start" }), cancel: async () => {} };
  const noPolicy = new GpuOrchestrator([adapter], { operationalCreditBudget: 100, allowPaidExecution: true });
  assert.equal(noPolicy.validate(req), "authorized_model_artifact_not_configured");
  assert.equal((await noPolicy.run(req, 10)).status, "blocked");
});

test("rejects model ref or digest not matching the approved artifact", async () => {
  const o = new GpuOrchestrator([], { operationalCreditBudget: 100, allowPaidExecution: true, ...modelPolicy });
  assert.equal(o.validate({ ...req, modelRef: "unapproved" }), "model_ref_not_authorized");
  assert.equal(o.validate({ ...req, modelSha256: "b".repeat(64) }), "model_artifact_digest_mismatch");
  assert.equal(o.validate({ ...req, modelSha256: "not-a-digest" }), "model_artifact_digest_mismatch");
});


test("rejects malformed inference controls before provider selection", async () => {
  let quoteCalls = 0;
  const adapter = { name: "runpod" as const, quote: async () => { quoteCalls += 1; return { provider: "runpod" as const, compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; }, start: async () => ({ providerJobId: "must-not-start" }), cancel: async () => {} };
  const o = new GpuOrchestrator([adapter], { operationalCreditBudget: 100, allowPaidExecution: true, ...modelPolicy });
  for (const invalid of [
    { ...req, maxTokens: 0 },
    { ...req, maxTokens: -1 },
    { ...req, maxTokens: 1.5 },
    { ...req, temperature: Number.NaN },
    { ...req, temperature: 2.1 },
    { ...req, contextTokens: -5 },
    { ...req, contextTokens: 1.2 },
  ]) {
    assert.notEqual(o.validate(invalid), null);
  }
  assert.equal(quoteCalls, 0);
});

test("rejects malformed configured model digest", () => {
  const o = new GpuOrchestrator([], { operationalCreditBudget: 100, allowPaidExecution: true, authorizedModelRef: "axyron-atomic-2", authorizedModelSha256: "not-a-sha256" });
  assert.equal(o.validate(req), "authorized_model_digest_invalid");
});


test("RunPod rejects successful HTTP responses without a real provider job id", async () => {
  const adapter = new RunpodAdapter({ apiKey: "test", endpointId: "endpoint", fetchImpl: (async () => new Response(JSON.stringify({ status: "IN_QUEUE" }), { status: 200 })) as typeof fetch });
  await assert.rejects(() => adapter.start(req), /runpod_start_missing_job_id/);
});

test("Modal rejects successful HTTP responses without a real provider job id", async () => {
  const adapter = new ModalAdapter({ endpointBaseUrl: "https://example.invalid", fetchImpl: (async () => new Response(JSON.stringify({ status: "queued" }), { status: 200 })) as typeof fetch });
  await assert.rejects(() => adapter.start(req), /modal_start_missing_job_id/);
});

test("provider adapters attach bounded request timeouts", async () => {
  let signal: AbortSignal | null | undefined;
  const adapter = new RunpodAdapter({ apiKey: "test", endpointId: "endpoint", timeoutMs: 500000, fetchImpl: (async (_input, init) => { signal = init?.signal; return new Response(JSON.stringify({ id: "job-1" }), { status: 200 }); }) as typeof fetch });
  const result = await adapter.start(req);
  assert.equal(result.providerJobId, "job-1");
  assert.ok(signal instanceof AbortSignal);
  assert.equal(signal?.aborted, false);
});
