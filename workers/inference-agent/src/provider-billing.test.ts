import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGpuAiBilling } from "./provider-billing.ts";

test("normalizes a measured GPU.ai function run receipt", () => {
  assert.deepEqual(normalizeGpuAiBilling({ cost_usd: 0.012345, run_id: "run-123" }), {
    provider: "gpu.ai",
    source: "gpuai_function_run",
    measured: true,
    costUsd: 0.012345,
    runId: "run-123",
  });
});

test("accepts a numeric decimal string without inventing a cost", () => {
  assert.equal(normalizeGpuAiBilling({ cost_usd: "0.05" }).costUsd, 0.05);
});

test("marks missing, negative, and non-finite provider cost as unmeasured", () => {
  for (const value of [undefined, { cost_usd: -0.1 }, { cost_usd: "NaN" }, { cost_usd: Infinity }]) {
    const result = normalizeGpuAiBilling(value);
    assert.equal(result.measured, false);
    assert.equal(result.costUsd, null);
  }
});

test("bounds the provider run identifier", () => {
  const result = normalizeGpuAiBilling({ cost_usd: 0, run_id: "x".repeat(200) });
  assert.equal(result.runId?.length, 128);
});
