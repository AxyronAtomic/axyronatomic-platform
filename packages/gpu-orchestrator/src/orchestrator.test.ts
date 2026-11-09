import test from "node:test";
import assert from "node:assert/strict";
import { DryRunAdapter, GpuOrchestrator } from "./index.ts";

test("blocks when no compatible provider", async () => {
  const o = new GpuOrchestrator([new DryRunAdapter("runpod")], { operationalCreditBudget: 100, allowPaidExecution: false });
  const r = await o.run({ userId:"u", modelRef:"axyron-2", prompt:"hi", maxTokens: 64 }, 10);
  assert.equal(r.status, "not_configured");
});

test("blocks paid execution without authorization", async () => {
  const o = new GpuOrchestrator([{ name:"modal", quote: async()=>({provider:"modal",compatible:true,estimatedCredits:5,estimatedSeconds:10}), start: async()=>({providerJobId:"x"}), cancel: async()=>{} }], { operationalCreditBudget: 100, allowPaidExecution: false });
  const r = await o.run({ userId:"u", modelRef:"axyron-2", prompt:"hi", maxTokens: 64 }, 10);
  assert.equal(r.status, "blocked");
  assert.equal(r.reason, "paid_execution_not_authorized");
});
