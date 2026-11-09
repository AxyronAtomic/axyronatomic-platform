import test from "node:test";
import assert from "node:assert/strict";
import { DryRunAdapter, GpuOrchestrator, ModalAdapter, RunpodAdapter } from "./index.ts";

const req = { userId: "u", modelRef: "axyron-atomic-2", prompt: "hi", maxTokens: 64 };

test("blocks when no compatible provider", async () => {
  const o = new GpuOrchestrator([new DryRunAdapter("runpod"), new ModalAdapter({})], { operationalCreditBudget: 100, allowPaidExecution: false });
  const r = await o.run(req, 10);
  assert.equal(r.status, "not_configured");
});

test("blocks paid execution without authorization", async () => {
  const o = new GpuOrchestrator([{ name: "modal", quote: async () => ({ provider: "modal", compatible: true, estimatedCredits: 5, estimatedSeconds: 10 }), start: async () => ({ providerJobId: "x" }), cancel: async () => {} }], { operationalCreditBudget: 100, allowPaidExecution: false });
  const r = await o.run(req, 10);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "paid_execution_not_authorized");
});

test("blocks over operational budget", async () => {
  const o = new GpuOrchestrator([{ name: "runpod", quote: async () => ({ provider: "runpod", compatible: true, estimatedCredits: 50, estimatedSeconds: 10 }), start: async () => ({ providerJobId: "x" }), cancel: async () => {} }], { operationalCreditBudget: 10, allowPaidExecution: true });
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
  const o = new GpuOrchestrator([new DryRunAdapter("modal")], { operationalCreditBudget: 100, allowPaidExecution: false, maxTokens: 128 });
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
