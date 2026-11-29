import test from "node:test";
import assert from "node:assert/strict";
import { fetchGpuAiUsage } from "./gpuai-billing.ts";

test("GPU.ai usage reader aggregates provider-metered GPU seconds and cents", async () => {
  const result = await fetchGpuAiUsage("test-key", 30, async () => new Response(JSON.stringify({
    data: [
      { bucket_start: "2026-11-28T00:00:00Z", gpu_type: "l40s", instance_id: "fn-axyron-inference-1", gpu_seconds: 3600, cost_cents: 75 },
      { bucket_start: "2026-11-29T00:00:00Z", gpu_type: "l40s", instance_id: "fn-axyron-inference-1", gpu_seconds: 1800, cost_cents: 38 },
    ],
    next_cursor: null,
  }), { status: 200, headers: { "content-type": "application/json" } }));
  assert.equal(result.totals.gpuSeconds, 5400);
  assert.equal(result.totals.costCents, 113);
  assert.equal(result.totals.costUsd, 1.13);
  assert.equal(result.rows[0].instance_id, "fn-axyron-inference-1");
  assert.equal(result.complete, true);
});

test("GPU.ai usage reader paginates without losing provider charges", async () => {
  let calls = 0;
  const result = await fetchGpuAiUsage("test-key", 7, async () => {
    calls += 1;
    return new Response(JSON.stringify(calls === 1
      ? { data: [{ bucket_start: "2026-11-28T00:00:00Z", gpu_seconds: 10, cost_cents: 2 }], next_cursor: "page-2" }
      : { data: [{ bucket_start: "2026-11-29T00:00:00Z", gpu_seconds: 20, cost_cents: 3 }], next_cursor: null }), {
      status: 200, headers: { "content-type": "application/json" },
    });
  });
  assert.equal(calls, 2);
  assert.equal(result.totals.gpuSeconds, 30);
  assert.equal(result.totals.costCents, 5);
  assert.equal(result.complete, true);
});

test("GPU.ai usage reader rejects malformed metering instead of treating it as zero", async () => {
  await assert.rejects(
    () => fetchGpuAiUsage("test-key", 30, async () => new Response(JSON.stringify({
      data: [{ bucket_start: "bad-date", gpu_seconds: 0, cost_cents: 0 }], next_cursor: null,
    }), { status: 200 })),
    /gpuai_usage_schema_invalid/,
  );
});
