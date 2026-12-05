import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, readFile, symlink, chmod } from "node:fs/promises";

const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "axyron-compute-agent-"));
process.env.AXYRON_COMPUTE_CONFIG_DIR = temporaryDirectory;
const policyModule = await import("./src/local-policy.mjs");

test("contribution is disabled until explicit consent and revoke disables it", async () => {
  try {
    let policy = await policyModule.loadPolicy();
    assert.equal(policy.consent.accepted, false);
    assert.equal(policy.enabled, false);
    policy = await policyModule.acceptConsent();
    assert.equal(policy.consent.accepted, true);
    policy = await policyModule.updateLocalPolicy({ enabled: true });
    assert.equal(policy.enabled, true);
    policy = await policyModule.revokeConsent();
    assert.equal(policy.consent.accepted, false);
    assert.equal(policy.enabled, false);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});

test("unsafe resource limits and malformed schedule entries are rejected", async () => {
  await assert.rejects(
    policyModule.updateLocalPolicy({ maxGpuPercent: 101 }),
    /maxGpuPercent_must_be_0_to_100/,
  );
  await assert.rejects(
    policyModule.savePolicy({
      ...policyModule.DEFAULT_POLICY,
      schedule: { timezone: "local", windows: [{ days: [8], start: "08:00", end: "17:00" }] },
    }),
    /compute_schedule_window_invalid/,
  );
});

test("policy files with overly broad POSIX permissions are rejected", async () => {
  if (process.platform === "win32") return;
  try {
    await policyModule.savePolicy(policyModule.DEFAULT_POLICY);
    await chmod(policyModule.CONFIG_PATH, 0o644);
    await assert.rejects(policyModule.loadPolicy(), /compute_policy_permissions_too_open/);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
});
