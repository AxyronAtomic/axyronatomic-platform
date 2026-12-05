import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";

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

test("unsafe resource limits are rejected", async () => {
  await assert.rejects(
    policyModule.updateLocalPolicy({ maxGpuPercent: 101 }),
    /maxGpuPercent_must_be_0_to_100/,
  );
});
