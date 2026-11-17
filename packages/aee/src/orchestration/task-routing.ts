/**
 * Static routing from central-orchestrator task types to the existing
 * thirty-worker catalogue. Each route names a worker whose contract owns the
 * real handler for the task. Unknown task types keep the local deterministic
 * fallback and are not silently assigned to an unrelated worker.
 */
export interface AeeTaskRoute {
  workerId: string;
}

export const AEE_TASK_ROUTES: Readonly<Record<string, AeeTaskRoute>> = Object.freeze({
  objective_analysis: { workerId: "worker-08" },
  dependency_planning: { workerId: "worker-01" },
  source_research: { workerId: "worker-07" },
  technical_analysis: { workerId: "worker-08" },
  security_audit: { workerId: "worker-26" },
  vulnerability_triage: { workerId: "worker-27" },
  defense_planning: { workerId: "worker-28" },
  benchmark_measurement: { workerId: "worker-20" },
  quality_evaluation: { workerId: "worker-21" },
  regression_check: { workerId: "worker-22" },
  learning_analysis: { workerId: "worker-10" },
  data_curation: { workerId: "worker-11" },
  learning_plan: { workerId: "worker-12" },
  code_review: { workerId: "worker-24" },
  test_planning: { workerId: "worker-22" },
  architecture_review: { workerId: "worker-23" },
  recovery_diagnosis: { workerId: "worker-29" },
  recovery_planning: { workerId: "worker-29" },
  training_readiness: { workerId: "worker-14" },
  training_telemetry_review: { workerId: "worker-16" },
  experiment_design: { workerId: "worker-17" },
  experiment_readiness: { workerId: "worker-18" },
  experiment_analysis: { workerId: "worker-19" },
  result_verification: { workerId: "worker-30" },
});

export function findAeeTaskRoute(taskType: string): AeeTaskRoute | null {
  return AEE_TASK_ROUTES[taskType] ?? null;
}
