const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,127}$/;
const MAX_ENVELOPE_BYTES = 16 * 1024;
const MAX_CLOCK_SKEW_MS = 30_000;
const MAX_ENVELOPE_AGE_MS = 5 * 60_000;

function reject(reason) {
  return { accepted: false, launchAllowed: false, status: "rejected", reason };
}

function exactKeys(value, allowed) {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function canonicalTimestamp(value) {
  if (typeof value !== "string") return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  try {
    return new Date(timestamp).toISOString() === value ? timestamp : null;
  } catch {
    return null;
  }
}

/**
 * Validates a strictly local, declarative inference envelope.
 * It intentionally accepts no command, executable, path, shell, environment,
 * plugin, URL, or arbitrary payload field. Validation never launches work.
 */
export function validateLocalJobEnvelope(envelope, {
  now = new Date(),
  maxGpuPercent = 100,
  maxDurationSeconds = 900,
} = {}) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return reject("envelope_must_be_an_object");
  }

  let encoded;
  try {
    encoded = JSON.stringify(envelope);
  } catch {
    return reject("envelope_not_serializable");
  }
  if (Buffer.byteLength(encoded, "utf8") > MAX_ENVELOPE_BYTES) return reject("envelope_too_large");

  const fields = [
    "schemaVersion", "jobId", "nonce", "issuedAt", "expiresAt",
    "kind", "modelId", "modelSha256", "runtime", "resources",
  ];
  if (!exactKeys(envelope, fields)) return reject("unknown_or_missing_envelope_fields");
  if (envelope.schemaVersion !== 1) return reject("unsupported_envelope_version");
  if (!UUID_PATTERN.test(envelope.jobId || "") || !UUID_PATTERN.test(envelope.nonce || "")) {
    return reject("invalid_job_or_nonce_id");
  }
  if (envelope.kind !== "inference") return reject("unsupported_job_kind");
  if (typeof envelope.modelId !== "string" || !MODEL_ID_PATTERN.test(envelope.modelId)) {
    return reject("invalid_model_id");
  }
  if (typeof envelope.modelSha256 !== "string" || !SHA256_PATTERN.test(envelope.modelSha256)) {
    return reject("invalid_model_digest");
  }
  if (!["llama.cpp", "vllm"].includes(envelope.runtime)) return reject("unsupported_runtime");

  const issuedAt = canonicalTimestamp(envelope.issuedAt);
  const expiresAt = canonicalTimestamp(envelope.expiresAt);
  const current = now instanceof Date ? now.getTime() : NaN;
  if (issuedAt === null || expiresAt === null || !Number.isFinite(current)) {
    return reject("invalid_envelope_time");
  }
  if (issuedAt > current + MAX_CLOCK_SKEW_MS) return reject("issued_in_the_future");
  if (expiresAt <= current) return reject("envelope_expired");
  if (expiresAt <= issuedAt || expiresAt - issuedAt > MAX_ENVELOPE_AGE_MS) {
    return reject("invalid_envelope_lifetime");
  }

  const resources = envelope.resources;
  if (!resources || typeof resources !== "object" || Array.isArray(resources)
    || !exactKeys(resources, ["cpuPercent", "memoryMb", "gpuPercent", "durationSeconds"])) {
    return reject("invalid_resource_contract");
  }
  const { cpuPercent, memoryMb, gpuPercent, durationSeconds } = resources;
  if (!Number.isInteger(cpuPercent) || cpuPercent < 1 || cpuPercent > 100) return reject("cpu_budget_out_of_range");
  if (!Number.isInteger(memoryMb) || memoryMb < 256 || memoryMb > 131072) return reject("memory_budget_out_of_range");
  if (!Number.isInteger(gpuPercent) || gpuPercent < 0 || gpuPercent > Math.min(100, maxGpuPercent)) {
    return reject("gpu_budget_exceeds_local_policy");
  }
  if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > maxDurationSeconds) {
    return reject("duration_budget_out_of_range");
  }

  return {
    accepted: true,
    launchAllowed: false,
    status: "validated_not_executable",
    jobId: envelope.jobId,
    modelId: envelope.modelId,
    runtime: envelope.runtime,
    resources: { cpuPercent, memoryMb, gpuPercent, durationSeconds },
    reason: "No local model allowlist, durable replay store, sandbox executor or resource enforcer is available.",
    blockers: [
      "model_registry_allowlist_not_connected",
      "durable_replay_protection_not_implemented",
      "sandbox_executor_not_implemented",
      "resource_budgets_are_not_enforced",
    ],
  };
}

export function createLocalSupervisor({ maxGpuPercent = 100, maxDurationSeconds = 900 } = {}) {
  return Object.freeze({
    inspect(envelope, options = {}) {
      // Caller-supplied clock is useful for deterministic inspection; local
      // resource ceilings remain supervisor-owned and cannot be overridden.
      return validateLocalJobEnvelope(envelope, {
        ...options,
        maxGpuPercent,
        maxDurationSeconds,
      });
    },
    capabilities: Object.freeze({
      acceptsRemoteJobs: false,
      executesProcesses: false,
      persistsReplayState: false,
      enforcesResourceBudgets: false,
    }),
  });
}
