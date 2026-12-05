import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRuntimeAdmission } from "./src/runtime-readiness.mjs";

const policy = {
  enabled: true,
  consent: { accepted: true },
  maxGpuPercent: 50,
  maxTemperatureC: 80,
  schedule: { timezone: "UTC", windows: [] },
};
const hardwareProfile = {
  gpus: [{ temperatureC: 60, utilizationPercent: 20 }],
};

test("runtime admission never launches while executor and enforcement are incomplete", () => {
  const result = evaluateRuntimeAdmission({ policy, hardwareProfile });
  assert.equal(result.policyEligible, false);
  assert.equal(result.launchAllowed, false);
  assert.ok(result.blockers.includes("runtime_executor_not_implemented"));
  assert.ok(result.blockers.includes("bandwidth_limit_not_enforceable_yet"));
});

test("runtime admission blocks revoked or disabled consent", () => {
  const result = evaluateRuntimeAdmission({
    policy: { ...policy, enabled: false, consent: { accepted: false } },
    hardwareProfile,
  });
  assert.ok(result.blockers.includes("explicit_opt_in_required"));
  assert.equal(result.launchAllowed, false);
});

test("runtime admission blocks missing or unsafe GPU telemetry", () => {
  const result = evaluateRuntimeAdmission({
    policy,
    hardwareProfile: { gpus: [{ temperatureC: null, utilizationPercent: 90 }] },
  });
  assert.ok(result.blockers.includes("gpu_temperature_telemetry_unavailable"));
  assert.ok(result.blockers.includes("gpu_utilization_above_contributor_limit"));
  assert.equal(result.launchAllowed, false);
});

test("runtime admission enforces the configured contributor schedule", () => {
  const result = evaluateRuntimeAdmission({
    policy: {
      ...policy,
      schedule: { timezone: "UTC", windows: [{ days: [1], start: "09:00", end: "10:00" }] },
    },
    hardwareProfile,
    now: new Date("2026-12-06T12:00:00.000Z"),
  });
  assert.ok(result.blockers.includes("outside_contributor_schedule"));
  assert.equal(result.launchAllowed, false);
});
