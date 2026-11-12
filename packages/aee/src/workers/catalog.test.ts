import test from "node:test";
import assert from "node:assert/strict";
import { AEE_WORKERS } from "./registry.ts";
import { registerAeeWorkerCatalog } from "./catalog.ts";

test("catalog sync registers all 30 workers as registered and passes one timestamp", async () => {
  const calls: Array<{ id: string; status: string; now: Date }> = [];
  const now = new Date("2026-11-12T18:00:00.000Z");
  const result = await registerAeeWorkerCatalog({
    async registerWorker(definition, status, at) {
      calls.push({ id: definition.id, status: status!, now: at! });
    },
  }, AEE_WORKERS, now);
  assert.equal(result.registered, 30);
  assert.equal(result.status, "registered");
  assert.equal(calls.length, 30);
  assert.ok(calls.every((call) => call.status === "registered" && call.now === now));
});

test("catalog sync rejects duplicate IDs before writing", async () => {
  let writes = 0;
  const duplicate = [...AEE_WORKERS];
  duplicate[1] = { ...duplicate[1], id: duplicate[0].id };
  await assert.rejects(() => registerAeeWorkerCatalog({
    async registerWorker() { writes += 1; },
  }, duplicate), /invalid_or_duplicate_worker_id/);
  assert.equal(writes, 0);
});

test("catalog sync rejects worker self-approval and incomplete prohibited actions", async () => {
  const selfApprover = [...AEE_WORKERS];
  selfApprover[0] = { ...selfApprover[0], capabilities: [...selfApprover[0].capabilities, "aee:governance:approve"] };
  await assert.rejects(() => registerAeeWorkerCatalog({ async registerWorker() {} }, selfApprover), /worker_self_approval_capability_forbidden/);
  const unsafe = [...AEE_WORKERS];
  unsafe[0] = { ...unsafe[0], prohibited: ["infra:mutate", "gpu:provision", "production:deploy"] as never };
  await assert.rejects(() => registerAeeWorkerCatalog({ async registerWorker() {} }, unsafe), /worker_prohibited_capabilities_missing/);
});