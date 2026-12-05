import test from "node:test";
import assert from "node:assert/strict";
import { evaluateExecutionReadiness } from "./src/execution-readiness.mjs";

test("execution remains blocked when no local isolation, cgroup delegation or trust anchor exists", () => {
  const result = evaluateExecutionReadiness({
    admission: { policyEligible: true },
    isolation: { executorReady: false },
    cgroup: { preflightPassed: false },
    trustAnchor: { trusted: false, status: "rejected" },
  });
  assert.equal(result.status, "blocked");
  assert.equal(result.launchAllowed, false);
  assert.equal(result.checks.contributorAdmission, true);
  assert.equal(result.checks.processIsolation, false);
  assert.equal(result.checks.delegatedCgroupV2, false);
  assert.equal(result.checks.runtimeTrustAnchor, false);
  assert.ok(result.blockers.includes("sandbox_profile_not_implemented"));
  assert.ok(result.blockers.includes("process_start_gate_and_supervisor_not_implemented"));
});

test("even passing diagnostics cannot authorize execution before all implementation gates exist", () => {
  const result = evaluateExecutionReadiness({
    admission: { policyEligible: true },
    isolation: { executorReady: true },
    cgroup: { preflightPassed: true },
    trustAnchor: { trusted: true, status: "active" },
  });
  assert.equal(result.launchAllowed, false);
  assert.ok(result.blockers.includes("controller_job_authentication_not_connected"));
  assert.ok(result.blockers.includes("model_registry_allowlist_not_connected"));
  assert.ok(result.blockers.includes("gpu_throttling_not_enforced"));
});
