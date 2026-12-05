import test from "node:test";
import assert from "node:assert/strict";
import { createLocalSupervisor, validateLocalJobEnvelope } from "./src/supervisor-contract.mjs";

const now = new Date("2026-12-05T12:00:00.000Z");
const validEnvelope = {
  schemaVersion: 1,
  jobId: "123e4567-e89b-42d3-a456-426614174000",
  nonce: "123e4567-e89b-42d3-a456-426614174001",
  issuedAt: "2026-12-05T11:59:00.000Z",
  expiresAt: "2026-12-05T12:04:00.000Z",
  kind: "inference",
  modelId: "example-model-v1",
  modelSha256: "a".repeat(64),
  runtime: "llama.cpp",
  resources: { cpuPercent: 50, memoryMb: 4096, gpuPercent: 40, durationSeconds: 120 },
};

test("valid declarative envelope is inspected but never executable", () => {
  const result = validateLocalJobEnvelope(validEnvelope, { now });
  assert.equal(result.accepted, true);
  assert.equal(result.status, "validated_not_executable");
  assert.equal(result.launchAllowed, false);
});

test("rejects command and arbitrary payload fields", () => {
  const result = validateLocalJobEnvelope({ ...validEnvelope, command: "sh -c anything" }, { now });
  assert.equal(result.accepted, false);
  assert.equal(result.reason, "unknown_or_missing_envelope_fields");
});

test("rejects expired, future and overlong envelopes", () => {
  assert.equal(validateLocalJobEnvelope({
    ...validEnvelope, expiresAt: "2026-12-05T11:59:59.000Z",
  }, { now }).reason, "envelope_expired");
  assert.equal(validateLocalJobEnvelope({
    ...validEnvelope, issuedAt: "2026-12-05T12:01:00.000Z",
  }, { now }).reason, "issued_in_the_future");
  assert.equal(validateLocalJobEnvelope({
    ...validEnvelope, expiresAt: "2026-12-05T12:10:00.000Z",
  }, { now }).reason, "invalid_envelope_lifetime");
});

test("enforces local resource ceilings during validation", () => {
  const supervisor = createLocalSupervisor({ maxGpuPercent: 25, maxDurationSeconds: 60 });
  assert.equal(supervisor.inspect(validEnvelope, { now }).reason, "gpu_budget_exceeds_local_policy");
  assert.equal(supervisor.capabilities.executesProcesses, false);
  assert.equal(supervisor.capabilities.acceptsRemoteJobs, false);
});

test("rejects malformed resources and unsupported runtime", () => {
  assert.equal(validateLocalJobEnvelope({
    ...validEnvelope, runtime: "shell",
  }, { now }).reason, "unsupported_runtime");
  assert.equal(validateLocalJobEnvelope({
    ...validEnvelope, resources: { ...validEnvelope.resources, memoryMb: 0 },
  }, { now }).reason, "memory_budget_out_of_range");
});
