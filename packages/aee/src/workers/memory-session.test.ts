import test from "node:test";
import assert from "node:assert/strict";
import { createAeeWorkerMemorySession, type AeeWorkerMemoryStore } from "./memory-session.ts";

test("memory session binds every operation to its worker identity", async () => {
  const actors: string[] = [];
  const store = {
    assertWorker: async (workerId: string) => { actors.push(workerId); },
    put: async (input: { workerId: string }) => { actors.push(input.workerId); return {} as never; },
    get: async (input: { workerId: string }) => { actors.push(input.workerId); return null; },
    list: async (input: { workerId: string }) => { actors.push(input.workerId); return []; },
  } as unknown as AeeWorkerMemoryStore;
  const session = createAeeWorkerMemorySession(store, "worker-30");
  await session.put({ namespace: "training_operations/shared", key: "guide", content: { ok: true } });
  await session.get({ namespace: "training_operations/shared", key: "guide" });
  await session.list({ namespace: "training_operations/shared" });
  assert.deepEqual(actors, ["worker-30", "worker-30", "worker-30"]);
  assert.throws(() => createAeeWorkerMemorySession(store, ""), /invalid_worker_id/);
});
