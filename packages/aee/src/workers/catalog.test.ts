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

test("catalog rejects unknown teams, risks, capabilities and duplicate capabilities before writes", async () => {
  let writes = 0;
  const store = { async registerWorker() { writes += 1; } };
  const cases = [
    { ...AEE_WORKERS[0], team: "unknown" as never },
    { ...AEE_WORKERS[0], risk: "admin" as never },
    { ...AEE_WORKERS[0], capabilities: ["aee:read", "unknown:capability"] as never },
    { ...AEE_WORKERS[0], capabilities: ["aee:read", "aee:read"] as never },
    { ...AEE_WORKERS[0], capabilities: ["aee:plan"] as never },
  ];
  for (const invalid of cases) {
    const catalogue = [...AEE_WORKERS];
    catalogue[0] = invalid;
    await assert.rejects(() => registerAeeWorkerCatalog(store, catalogue));
  }
  assert.equal(writes, 0);
});

test("catalog snapshots and freezes definitions before persistence", async () => {
  let received: readonly (typeof AEE_WORKERS[number])[] | undefined;
  await registerAeeWorkerCatalog({
    async registerWorker() {},
    async registerWorkers(definitions) { received = definitions; },
  }, AEE_WORKERS);
  assert.ok(received);
  assert.ok(Object.isFrozen(received));
  assert.ok(Object.isFrozen(received[0]));
  assert.ok(Object.isFrozen(received[0].capabilities));
  assert.ok(Object.isFrozen(received[0].prohibited));
});

test("catalog rejects malformed worker records before the first write", async () => {
  let writes = 0;
  const catalogue = [...AEE_WORKERS] as Array<(typeof AEE_WORKERS)[number]>;
  catalogue[0] = Object.create(null) as (typeof AEE_WORKERS)[number];
  await assert.rejects(() => registerAeeWorkerCatalog({
    async registerWorker() { writes += 1; },
  }, catalogue));
  assert.equal(writes, 0);
});


test("catalog rejects accessors and unsafe array shapes without invoking getters or writing", async () => {
  let getterCalls = 0;
  let writes = 0;
  const accessor = { ...AEE_WORKERS[0] };
  Object.defineProperty(accessor, "name", { enumerable: true, get() { getterCalls += 1; return "unsafe"; } });
  const sparse = { ...AEE_WORKERS[0], capabilities: new Array(2) as never };
  const arrayAccessor = [...AEE_WORKERS[0].capabilities];
  Object.defineProperty(arrayAccessor, "0", { enumerable: true, get() { getterCalls += 1; return "aee:read"; } });
  const accessorArray = { ...AEE_WORKERS[0], capabilities: arrayAccessor };
  for (const invalid of [accessor, sparse, accessorArray]) {
    const catalogue = [...AEE_WORKERS];
    catalogue[0] = invalid as never;
    await assert.rejects(() => registerAeeWorkerCatalog({
      async registerWorker() { writes += 1; },
    }, catalogue));
  }
  assert.equal(getterCalls, 0);
  assert.equal(writes, 0);
});
