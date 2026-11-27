import test from "node:test";
import assert from "node:assert/strict";
import { GpuOrchestrator, classifyProviderStatus, normalizeProviderStatus, type JobRequest, type OrchestratorEvent, type ProviderAdapter } from "./index.ts";

const req: JobRequest = { userId: "u", modelRef: "axyron-atomic-2", modelSha256: "a".repeat(64), prompt: "secret prompt text", maxTokens: 64, idempotencyKey: "job-0001" };
const policy = { authorizedModelRef: "axyron-atomic-2", authorizedModelSha256: "a".repeat(64) };
const cfg = { operationalCreditBudget: 100, allowPaidExecution: true, ...policy };

function adapter(overrides: Partial<ProviderAdapter> = {}): ProviderAdapter {
  return {
    name: "onlinegpu",
    quote: async () => ({ provider: "onlinegpu", compatible: true, estimatedCredits: 5, estimatedSeconds: 10 }),
    start: async () => ({ providerJobId: "pj-1" }),
    cancel: async () => {},
    ...overrides,
  };
}

test("status classification is exact-match, never substring", () => {
  for (const bad of ["unsuccessful", "incomplete", "completed_with_errors", "not_done", "uncompleted", "", undefined, null, 42]) {
    assert.equal(classifyProviderStatus(bad), "unknown", String(bad));
  }
  assert.equal(classifyProviderStatus("COMPLETED"), "succeeded");
  assert.equal(classifyProviderStatus(" Succeeded "), "succeeded");
  assert.equal(classifyProviderStatus("failed"), "failed");
  assert.equal(classifyProviderStatus("Timed Out"), "timed_out");
  assert.equal(classifyProviderStatus("cancelled"), "canceled");
  assert.equal(classifyProviderStatus("IN_PROGRESS"), "running");
  assert.equal(classifyProviderStatus("__proto__"), "unknown");
});

test("normalizeProviderStatus does not report success for ambiguous provider states", async () => {
  const a = adapter({ getStatus: async () => ({ status: "completed_with_errors", output: { text: "partial" } }) });
  assert.equal((await normalizeProviderStatus(a, "x")).lifecycle, "unknown");
  const f = adapter({ getStatus: async () => ({ status: "failed" }) });
  const r = await normalizeProviderStatus(f, "x");
  assert.equal(r.lifecycle, "failed");
  assert.equal(r.error, "provider_failed");
});

test("non-finite or negative quotes cannot bypass budget checks", async () => {
  for (const credits of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
    let starts = 0;
    const o = new GpuOrchestrator([adapter({
      quote: async () => ({ provider: "onlinegpu", compatible: true, estimatedCredits: credits, estimatedSeconds: 1 }),
      start: async () => { starts += 1; return { providerJobId: "x" }; },
    })], cfg);
    const r = await o.run(req, 100);
    assert.equal(r.status, "not_configured", String(credits));
    assert.equal(starts, 0);
  }
  const nanSeconds = new GpuOrchestrator([adapter({ quote: async () => ({ provider: "onlinegpu", compatible: true, estimatedCredits: 1, estimatedSeconds: Number.NaN }) })], cfg);
  assert.equal((await nanSeconds.run(req, 100)).status, "not_configured");
});

test("invalid reserved credits or budget fail closed", async () => {
  const o = new GpuOrchestrator([adapter()], cfg);
  assert.equal((await o.run(req, Number.NaN)).reason, "insufficient_reserved_credits");
  const nanBudget = new GpuOrchestrator([adapter()], { ...cfg, operationalCreditBudget: Number.NaN });
  assert.equal((await nanBudget.run(req, 100)).reason, "over_operational_budget");
});

test("submission requires an idempotency key and never reaches the provider without one", async () => {
  let starts = 0;
  const o = new GpuOrchestrator([adapter({ start: async () => { starts += 1; return { providerJobId: "x" }; } })], cfg);
  for (const key of [undefined, "", "has space", "x".repeat(129)]) {
    const r = await o.run({ ...req, idempotencyKey: key }, 10);
    assert.equal(r.status, "blocked");
    assert.equal(r.reason, "idempotency_key_required");
  }
  assert.equal(starts, 0);
});

test("idempotency key is forwarded to the provider and echoed in the result", async () => {
  let seen: string | undefined;
  const o = new GpuOrchestrator([adapter({ start: async (r) => { seen = r.idempotencyKey; return { providerJobId: "pj-9", endpoint: "https://example.invalid" }; } })], cfg);
  const r = await o.run(req, 10);
  assert.equal(r.status, "submitted");
  assert.equal(r.providerJobId, "pj-9");
  assert.equal(r.idempotencyKey, "job-0001");
  assert.equal(seen, "job-0001");
  assert.equal(r.orphanRisk, undefined);
});

test("failed or reference-less submission is blocked but flagged as orphan risk", async () => {
  const events: OrchestratorEvent[] = [];
  const thrower = new GpuOrchestrator([adapter({ start: async () => { throw new Error("socket timeout token=SECRET"); } })], { ...cfg, onEvent: e => events.push(e) });
  const t = await thrower.run(req, 10);
  assert.equal(t.status, "blocked");
  assert.equal(t.reason, "provider_submission_failed");
  assert.equal(t.orphanRisk, true);
  assert.equal(t.idempotencyKey, "job-0001");

  const empty = new GpuOrchestrator([adapter({ start: async () => ({ providerJobId: "   " }) })], { ...cfg, onEvent: e => events.push(e) });
  const e = await empty.run(req, 10);
  assert.equal(e.reason, "provider_submission_missing_reference");
  assert.equal(e.orphanRisk, true);

  const dump = JSON.stringify(events);
  assert.ok(events.length >= 2);
  assert.ok(!dump.includes("SECRET"));
  assert.ok(!dump.includes("secret prompt text"));
});

test("a throwing event sink never breaks execution", async () => {
  const o = new GpuOrchestrator([adapter({ start: async () => { throw new Error("x"); } })], { ...cfg, onEvent: () => { throw new Error("sink down"); } });
  const r = await o.run(req, 10);
  assert.equal(r.reason, "provider_submission_failed");
});

test("reconcileSubmission maps provider lookups deterministically", async () => {
  const found = new GpuOrchestrator([adapter({ findByIdempotencyKey: async () => ({ providerJobId: "pj-7" }) })], cfg);
  assert.deepEqual(await found.reconcileSubmission("onlinegpu", "job-0001"), { status: "found", providerJobId: "pj-7", endpoint: undefined });
  const none = new GpuOrchestrator([adapter({ findByIdempotencyKey: async () => null })], cfg);
  assert.equal((await none.reconcileSubmission("onlinegpu", "job-0001")).status, "not_found");
  const unsupported = new GpuOrchestrator([adapter()], cfg);
  assert.equal((await unsupported.reconcileSubmission("onlinegpu", "job-0001")).status, "unsupported");
  const broken = new GpuOrchestrator([adapter({ findByIdempotencyKey: async () => { throw new Error("down"); } })], cfg);
  assert.equal((await broken.reconcileSubmission("onlinegpu", "job-0001")).status, "error");
});
