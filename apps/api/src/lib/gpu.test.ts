import test from "node:test";
import assert from "node:assert/strict";
import { gpuOrchestrator, makeOrchestrator } from "./gpu.ts";
import type { ProviderAdapter } from "@axyron/gpu-orchestrator";

const prevEnv = { ...process.env };

function restore() {
  for (const k of Object.keys(process.env)) if (!(k in prevEnv)) delete (process.env as any)[k];
  for (const [k, v] of Object.entries(prevEnv)) (process.env as any)[k] = v;
  delete (globalThis as any).__axyronTestGpuAdapter;
}

test("gpu orchestrator proxy preserves method context and behavior", async () => {
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.APP_ENV = "test";
  delete (globalThis as any).__axyronTestGpuAdapter;
  const adapters = gpuOrchestrator.getAdapters();
  assert.deepEqual(adapters, ["gpu.ai"]);
  const req = { userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF, modelRevision: "b".repeat(40), modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256, prompt: "hi", maxTokens: 10 };
  assert.equal(gpuOrchestrator.validate(req as any), null);
  const run = await gpuOrchestrator.run(req as any, 10);
  assert.equal(run.status, "not_configured");
  assert.ok(typeof gpuOrchestrator.getAdapter === "function");
  restore();
});

test("test-only adapter injection is ignored outside APP_ENV=test", async () => {
  process.env.APP_ENV = "production";
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  const adapter: ProviderAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; },
    async start() { return { providerJobId: "p" }; },
    async cancel() {},
  };
  (globalThis as any).__axyronTestGpuAdapter = adapter;
  const o = makeOrchestrator();
  assert.deepEqual(o.getAdapters(), ["gpu.ai"]);
  const r = await o.run({ userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF, modelRevision: process.env.AXYRON_MODEL_REVISION, modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256, prompt: "hi", maxTokens: 10 } as any, 10);
  assert.notEqual(r.status, "submitted");
  restore();
});

test("test-only adapter injection allowed only in test and never enables real paid execution", async () => {
  process.env.APP_ENV = "test";
  process.env.AXYRON_MODEL_REVISION = "b".repeat(40);
  process.env.ALLOW_PAID_GPU_EXECUTION = "false";
  process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
  process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
  const adapter: ProviderAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 1, estimatedSeconds: 1 }; },
    async start() { return { providerJobId: "p-test" }; },
    async cancel() {},
  };
  (globalThis as any).__axyronTestGpuAdapter = adapter;
  const r = await gpuOrchestrator.run({ userId: "u", modelRef: process.env.AXYRON_AUTHORIZED_MODEL_REF, modelRevision: process.env.AXYRON_MODEL_REVISION, modelSha256: process.env.AXYRON_AUTHORIZED_MODEL_SHA256, prompt: "hi", maxTokens: 10 } as any, 10);
  assert.equal(r.status, "submitted");
  assert.equal(r.providerJobId, "p-test");
  // real paid flag remains false in env
  assert.equal(process.env.ALLOW_PAID_GPU_EXECUTION, "false");
  restore();
});
