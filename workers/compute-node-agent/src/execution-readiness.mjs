const REQUIRED_EXECUTION_GATES = Object.freeze([
  "controller_job_authentication_not_connected",
  "model_registry_allowlist_not_connected",
  "runtime_binary_selection_not_bound_to_job_policy",
  "sandbox_profile_not_implemented",
  "process_start_gate_and_supervisor_not_implemented",
  "gpu_throttling_not_enforced",
  "bandwidth_limit_not_enforced",
  "thermal_watchdog_not_implemented",
]);

export function evaluateExecutionReadiness({
  admission,
  isolation,
  cgroup,
  trustAnchor,
} = {}) {
  const checks = {
    contributorAdmission: admission?.policyEligible === true,
    processIsolation: isolation?.executorReady === true,
    delegatedCgroupV2: cgroup?.preflightPassed === true,
    runtimeTrustAnchor: trustAnchor?.trusted === true && trustAnchor?.status === "active",
  };
  const blockers = [];
  if (!checks.contributorAdmission) blockers.push("contributor_admission_not_satisfied");
  if (!checks.processIsolation) blockers.push("audited_process_isolation_unavailable");
  if (!checks.delegatedCgroupV2) blockers.push("explicit_cgroup_v2_delegation_not_confirmed");
  if (!checks.runtimeTrustAnchor) blockers.push("active_runtime_trust_anchor_unavailable");
  blockers.push(...REQUIRED_EXECUTION_GATES);

  return Object.freeze({
    status: "blocked",
    launchAllowed: false,
    checks: Object.freeze(checks),
    blockers: Object.freeze([...new Set(blockers)]),
    note: "This is an evidence aggregator only. Passing individual diagnostics does not authorize execution; no process is created, no runtime is invoked and no remote job is accepted.",
  });
}

export const EXECUTION_READINESS_REQUIRED_GATES = REQUIRED_EXECUTION_GATES;
