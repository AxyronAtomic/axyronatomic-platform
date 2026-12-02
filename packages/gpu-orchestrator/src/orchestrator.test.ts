import test from "node:test";
import assert from "node:assert/strict";
import { DryRunAdapter, GpuOrchestrator, normalizeProviderStatus, type ProviderAdapter } from "./index.ts";

const req = { userId: "u", modelRef: "axyron-atomic-2", modelRevision: "b".repeat(40), modelSha256: "a".repeat(64), prompt: "hi", maxTokens: 64 };
const modelPolicy = { authorizedModelRef: "axyron-atomic-2", authorizedModelRevision: "b".repeat(40), authorizedModelSha256: "a".repeat(64) };

function fakeAdapter(overrides: Partial<ProviderAdapter> = {}): ProviderAdapter {
  return {
    name: "gpu.ai",
    quote: async () => ({ provider: "gpu.ai", compatible: true, estimatedCredits: 5, estimatedSeconds: 10 }),
    start: async () => ({ providerJobId: "x" }),
    cancel: async () => {},
    ...overrides,
  };
}

test("blocks when no compatible provider", async () => {
  const o = new GpuOrchestrator([new DryRunAdapter("gpu.ai")], { operationalCreditBudget: 100, allowPaidExecution: false, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "not_configured");
});

test("rejects non-gpu.ai adapters at construction", async () => {
  const o = new GpuOrchestrator([{ ...fakeAdapter(), name: "other" as never }], { operationalCreditBudget: 100, allowPaidExecution: true, ...modelPolicy });
  assert.deepEqual(o.getAdapters(), []);
  assert.equal((await o.run(req, 10)).status, "not_configured");
});

test("blocks paid execution without authorization", async () => {
  const o = new GpuOrchestrator([fakeAdapter()], { operationalCreditBudget: 100, allowPaidExecution: false, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "paid_execution_not_authorized");
});

test("blocks over operational budget", async () => {
  const o = new GpuOrchestrator([fakeAdapter({ quote: async () => ({ provider: "gpu.ai", compatible: true, estimatedCredits: 50, estimatedSeconds: 10 }) })], { operationalCreditBudget: 10, allowPaidExecution: true, ...modelPolicy });
  const r = await o.run(req, 100);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "over_operational_budget");
});

test("validates excessive max tokens", async () => {
  const o = new GpuOrchestrator([new DryRunAdapter("gpu.ai")], { operationalCreditBudget: 100, allowPaidExecution: false, maxTokens: 128, ...modelPolicy });
  const r = await o.run({ ...req, maxTokens: 9999 }, 10);
  assert.equal(r.status, "blocked");
});

test("normalizes provider lifecycle states safely", async () => {
  const adapter = fakeAdapter({ getStatus: async () => ({ status: "COMPLETED", output: { text: "ok" } }) });
  const s = await normalizeProviderStatus(adapter, "x");
  assert.equal(s.lifecycle, "succeeded");
  const u = await normalizeProviderStatus(undefined, undefined);
  assert.equal(u.lifecycle, "unknown");
});

test("fails closed without an authorized immutable model artifact", async () => {
  const noPolicy = new GpuOrchestrator([fakeAdapter()], { operationalCreditBudget: 100, allowPaidExecution: true });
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
  const adapter = fakeAdapter({ quote: async () => { quoteCalls += 1; return { provider: "gpu.ai", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; } });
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
  const o = new GpuOrchestrator([], { operationalCreditBudget: 100, allowPaidExecution: true, authorizedModelRef: "axyron-atomic-2", authorizedModelRevision: "b".repeat(40), authorizedModelSha256: "not-a-sha256" });
  assert.equal(o.validate(req), "authorized_model_digest_invalid");
});


test("fails closed when provider quote throws", async () => {
  const o = new GpuOrchestrator([fakeAdapter({ quote: async () => { throw new Error("provider down"); } })], { operationalCreditBudget: 100, allowPaidExecution: true, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "not_configured");
  assert.equal(r.reason, "no_compatible_provider_configured");
});

test("fails closed when provider submission throws", async () => {
  const o = new GpuOrchestrator([fakeAdapter({ start: async () => { throw new Error("provider down"); } })], { operationalCreditBudget: 100, allowPaidExecution: true, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "unknown");
  assert.equal(r.reason, "provider_submission_outcome_unknown");
});

test("never reports submitted without a provider job reference", async () => {
  const o = new GpuOrchestrator([fakeAdapter({ start: async () => ({ providerJobId: "   " }) })], { operationalCreditBudget: 100, allowPaidExecution: true, ...modelPolicy });
  const r = await o.run(req, 10);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "provider_submission_missing_reference");
});
