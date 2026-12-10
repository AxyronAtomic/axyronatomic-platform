import test from "node:test";
import assert from "node:assert/strict";
import {
  COMPUTE_MAX_PROMPT_LENGTH,
  canSubmit,
  computeErrorMessage,
  computeModeAvailability,
  formatDuration,
  formatQuota,
  isActiveJobStatus,
  isUuid,
  jobStatusMeta,
  type ComputeQuota,
} from "./lib/compute.ts";

const UUID_V4 = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";

const healthyQuota: ComputeQuota = {
  enabled: true,
  policyConfigured: true,
  exhausted: false,
  exhaustedWindow: null,
  daily: { kind: "daily", startMs: 0, endMs: 1, limit: 20, used: 3, reserved: 1, remaining: 16 },
  monthly: { kind: "monthly", startMs: 0, endMs: 1, limit: 300, used: 40, reserved: 1, remaining: 259 },
};

test("compute error map resolves every audited code without leaking the raw code", () => {
  const codes = [
    "compute_free_plan_required",
    "compute_plan_not_supported",
    "compute_free_quota_exceeded",
    "compute_job_model_not_found",
    "compute_job_model_not_approved",
    "compute_job_model_runtime_unavailable",
    "compute_job_conflict",
    "compute_job_invalid_request",
    "invalid_job_model_id",
    "invalid_job_payload",
    "compute_jobs_disabled",
    "compute_user_jobs_disabled",
    "compute_model_registry_disabled",
    "compute_quota_unavailable",
    "compute_plan_unavailable",
    "compute_job_unavailable",
    "compute_job_not_found",
  ];
  for (const code of codes) {
    const message = computeErrorMessage(code);
    assert.ok(message.length > 20, `message too short for ${code}`);
    assert.ok(!message.includes(code), `message still exposes raw code ${code}`);
  }
});

test("compute error map: known codes differ from each other", () => {
  assert.notEqual(
    computeErrorMessage("compute_free_plan_required"),
    computeErrorMessage("compute_plan_not_supported"),
  );
  assert.notEqual(
    computeErrorMessage("compute_free_quota_exceeded"),
    computeErrorMessage("compute_job_conflict"),
  );
});

test("compute error map falls back with requestId", () => {
  const fallback = computeErrorMessage("unknown_compute_failure", "req-123");
  assert.match(fallback, /unknown_compute_failure/);
  assert.match(fallback, /req-123/);
  assert.equal(computeErrorMessage(null), "La operación no pudo completarse. Inténtalo de nuevo.");
});

test("isUuid accepts canonical v4 and rejects invalid values", () => {
  assert.equal(isUuid(UUID_V4), true);
  assert.equal(isUuid(UUID_V4.toUpperCase()), true);
  assert.equal(isUuid(`  ${UUID_V4}  `), true);
  assert.equal(isUuid(""), false);
  assert.equal(isUuid("not-a-uuid"), false);
  assert.equal(isUuid("6f1c2a3b4d5e4f608a7b9c0d1e2f3a4b"), false);
  assert.equal(isUuid("00000000-0000-0000-0000-000000000000"), false);
  assert.equal(isUuid(undefined), false);
  assert.equal(isUuid(42), false);
});

test("formatQuota handles missing and unconfigured quotas honestly", () => {
  assert.equal(formatQuota(null), "Cuota no disponible.");
  assert.equal(formatQuota(undefined), "Cuota no disponible.");
  assert.match(formatQuota({ ...healthyQuota, enabled: false }), /no está activa/);
  assert.match(
    formatQuota({ ...healthyQuota, policyConfigured: false }),
    /Política de cuota no configurada/,
  );
});

test("formatQuota reports real usage and exhausted windows", () => {
  const healthy = formatQuota(healthyQuota);
  assert.match(healthy, /Hoy: 3 de 20/);
  assert.match(healthy, /16 restantes/);
  assert.match(healthy, /Mes: 40 de 300/);

  const exhausted = formatQuota({
    ...healthyQuota,
    exhausted: true,
    exhaustedWindow: "daily",
  });
  assert.match(exhausted, /Cuota diaria agotada/);
});

test("computeModeAvailability keeps BYOK and Premium disabled with visible reasons", () => {
  const available = computeModeAvailability(healthyQuota);
  assert.equal(available.free.enabled, true);
  assert.equal(available.free.reason, null);
  assert.equal(available.byok.enabled, false);
  assert.ok(available.byok.reason && available.byok.reason.length > 10);
  assert.equal(available.premium.enabled, false);
  assert.ok(available.premium.reason && available.premium.reason.length > 10);

  const noQuota = computeModeAvailability(null);
  assert.equal(noQuota.free.enabled, false);
  assert.match(String(noQuota.free.reason), /Cuota no disponible/);

  const exhausted = computeModeAvailability({ ...healthyQuota, exhausted: true, exhaustedWindow: "monthly" });
  assert.equal(exhausted.free.enabled, false);
  assert.match(String(exhausted.free.reason), /mensual/);
});

test("canSubmit blocks invalid input and exhausted quota", () => {
  const base = { modelId: "tinyllama-1.1b", prompt: "Resume este texto", busy: false, quota: healthyQuota };
  assert.deepEqual(canSubmit(base), { allowed: true, reason: null });

  assert.equal(canSubmit({ ...base, modelId: "" }).allowed, false);
  assert.equal(canSubmit({ ...base, prompt: "   " }).allowed, false);
  assert.equal(canSubmit({ ...base, prompt: "x".repeat(COMPUTE_MAX_PROMPT_LENGTH + 1) }).allowed, false);
  assert.equal(canSubmit({ ...base, busy: true }).allowed, false);
  assert.equal(canSubmit({ ...base, maxPromptLength: 10 }).allowed, false);

  const exhausted = canSubmit({
    ...base,
    quota: { ...healthyQuota, exhausted: true, exhaustedWindow: "daily" },
  });
  assert.equal(exhausted.allowed, false);
  assert.match(String(exhausted.reason), /Cuota diaria agotada/);

  // Sin cuota disponible no se bloquea: la API responde con el error real.
  assert.equal(canSubmit({ ...base, quota: null }).allowed, true);
});

test("job status helpers classify active and terminal states", () => {
  assert.equal(isActiveJobStatus("queued"), true);
  assert.equal(isActiveJobStatus("running"), true);
  assert.equal(isActiveJobStatus("leased"), true);
  assert.equal(isActiveJobStatus("pending"), true);
  assert.equal(isActiveJobStatus("succeeded"), false);
  assert.equal(isActiveJobStatus("failed"), false);
  assert.equal(isActiveJobStatus(null), false);

  assert.deepEqual(jobStatusMeta("succeeded"), { key: "succeeded", label: "Completado", tone: "success" });
  assert.equal(jobStatusMeta("failed").tone, "danger");
  assert.equal(jobStatusMeta("running").tone, "active");
  assert.equal(jobStatusMeta("mystery").label, "Estado no disponible");
});

test("formatDuration renders real values and a dash for unknown", () => {
  assert.equal(formatDuration(null), "—");
  assert.equal(formatDuration(-1), "—");
  assert.equal(formatDuration(850), "850 ms");
  assert.equal(formatDuration(2500), "2.5 s");
  assert.equal(formatDuration(65_000), "1m 5s");
});
