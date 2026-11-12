import test from "node:test";
import assert from "node:assert/strict";
import { AEE_WORKERS, getAeeWorker } from "./registry.ts";

test("registers exactly 30 unique worker roles across six teams", () => {
  assert.equal(AEE_WORKERS.length, 30);
  assert.equal(new Set(AEE_WORKERS.map((worker) => worker.id)).size, 30);
  assert.equal(new Set(AEE_WORKERS.map((worker) => worker.team)).size, 6);
});

test("every worker has an explicit least-privilege profile", () => {
  for (const worker of AEE_WORKERS) {
    assert.ok(worker.specialty.length > 0);
    assert.ok(worker.capabilities.includes("aee:read"));
    assert.deepEqual(worker.prohibited, [
      "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
    ]);
  }
});

test("worker lookup does not synthesize unknown roles", () => {
  assert.equal(getAeeWorker("worker-01")?.name, "Core Coordinator");
  assert.equal(getAeeWorker("worker-31"), null);
});
