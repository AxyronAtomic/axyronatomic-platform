import test from "node:test";
import assert from "node:assert/strict";
import { normalizeGpuAiBilling } from "./provider-billing.ts";

test("normalizes a measured GPU.ai function run receipt", () => {
  assert.deepEqual(normalizeGpuAiBilling({ cost_usd: 0.012345, run_id: "run-123", warmup_cost_usd: 0.003, warmup_run_id: "warm-1", instance_id: "instance-1", warmup_instance_id: "instance-1", measured: true }), {
    provider: "gpu.ai",
    source: "gpuai_function_run",
    measured: true,
    generationCostUsd: 0.012345,
    warmupCostUsd: 0.003,
    totalCostUsd: 0.015345,
    runId: "run-123",
    warmupRunId: "warm-1",
    instanceId: "instance-1",
    warmupInstanceId: "instance-1",
  });
});

test("accepts a numeric decimal string without inventing a cost", () => {
  assert.equal(normalizeGpuAiBilling({ cost_usd: "0.05", warmup_cost_usd: "0", measured: true }).totalCostUsd, 0.05);
});

test("marks missing, negative, and non-finite provider cost as unmeasured", () => {
  for (const value of [undefined, { cost_usd: -0.1, warmup_cost_usd: 0, measured: true }, { cost_usd: "NaN", warmup_cost_usd: 0, measured: true }, { cost_usd: 0, warmup_cost_usd: Infinity, measured: true }, { cost_usd: 0, warmup_cost_usd: 0, measured: false }]) {
    const result = normalizeGpuAiBilling(value);
    assert.equal(result.measured, false);
    assert.equal(result.totalCostUsd, null);
  }
});

test("bounds the provider run identifier", () => {
  const result = normalizeGpuAiBilling({ cost_usd: 0, run_id: "x".repeat(200) });
  assert.equal(result.runId?.length, 128);
});
