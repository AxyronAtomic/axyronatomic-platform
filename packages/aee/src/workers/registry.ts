import type { AeeWorkerDefinition } from "@axyron/aee-contracts";

const NEVER: AeeWorkerDefinition["prohibited"] = [
  "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
];

function worker(
  id: string,
  name: string,
  team: AeeWorkerDefinition["team"],
  specialty: string,
  capabilities: AeeWorkerDefinition["capabilities"],
  risk: AeeWorkerDefinition["risk"] = "read_only",
): AeeWorkerDefinition {
  return Object.freeze({
    id,
    name,
    team,
    specialty,
    capabilities: Object.freeze([...capabilities]),
    risk,
    prohibited: Object.freeze([...NEVER]),
  });
}

/**
 * Static least-privilege role catalogue. Registration does not enable execution.
 * Team membership and role names follow the approved ten-team architecture.
 */
export const AEE_WORKERS: readonly AeeWorkerDefinition[] = [
  worker("worker-01", "Task Planner", "coordination_central_intelligence", "task decomposition and dependency planning", ["aee:read", "aee:plan"]),
  worker("worker-02", "Orchestrator", "coordination_central_intelligence", "coordination of governed worker workflows", ["aee:read", "aee:plan", "aee:analyze"]),
  worker("worker-03", "Supervisor", "coordination_central_intelligence", "worker lifecycle supervision and result checks", ["aee:read", "aee:analyze", "aee:evaluate"]),

  worker("worker-04", "Memory Manager", "memory_knowledge", "scoped memory operations and provenance", ["aee:read", "aee:memory:read", "aee:memory:write"], "controlled_write"),
  worker("worker-05", "Knowledge Curator", "memory_knowledge", "knowledge curation and source traceability", ["aee:read", "aee:memory:read", "aee:research"]),
  worker("worker-06", "Memory Auditor", "memory_knowledge", "memory integrity, conflict and duplicate review", ["aee:read", "aee:memory:read", "aee:evaluate"]),

  worker("worker-07", "Researcher", "research", "governed source discovery and synthesis", ["aee:read", "aee:research"], "proposal"),
  worker("worker-08", "Technical Analyst", "research", "technical investigation and evidence analysis", ["aee:read", "aee:research", "aee:analyze"]),
  worker("worker-09", "Scientific Researcher", "research", "scientific research and reproducible evidence", ["aee:read", "aee:research", "aee:evaluate"]),

  worker("worker-10", "Learning Analyst", "autonomous_learning", "learning evidence and outcome analysis", ["aee:read", "aee:analyze", "aee:evaluate"]),
  worker("worker-11", "Data Curator", "autonomous_learning", "dataset quality, provenance and curation proposals", ["aee:read", "aee:training:prepare"]),
  worker("worker-12", "Learning Strategist", "autonomous_learning", "bounded learning plans and trade-off analysis", ["aee:read", "aee:plan", "aee:analyze"]),
  worker("worker-13", "Knowledge Integrator", "autonomous_learning", "approval-gated knowledge integration proposals", ["aee:read", "aee:memory:read", "aee:memory:write"], "proposal"),

  worker("worker-14", "Training Planner", "model_training", "training configuration and readiness planning", ["aee:read", "aee:training:prepare", "aee:plan"]),
  worker("worker-15", "Training Operator", "model_training", "authorized training operation planning; no execution authority", ["aee:read", "aee:training:prepare"], "proposal"),
  worker("worker-16", "Training Monitor", "model_training", "read-only training telemetry and anomaly review", ["aee:read", "aee:training:monitor", "aee:analyze"]),

  worker("worker-17", "Experiment Designer", "experimentation", "experiment protocol and acceptance design", ["aee:read", "aee:plan", "aee:evaluate"]),
  worker("worker-18", "Experiment Runner", "experimentation", "experiment run readiness and authorization checks", ["aee:read", "aee:evaluate"]),
  worker("worker-19", "Experiment Analyst", "experimentation", "experiment result and evidence analysis", ["aee:read", "aee:evaluate", "aee:analyze"]),

  worker("worker-20", "Benchmark Engineer", "evaluation", "benchmark protocol and measurement design", ["aee:read", "aee:evaluate"]),
  worker("worker-21", "Quality Evaluator", "evaluation", "quality evaluation against acceptance criteria", ["aee:read", "aee:evaluate", "aee:analyze"], "proposal"),
  worker("worker-22", "Regression Detector", "evaluation", "regression and test evidence analysis", ["aee:read", "aee:evaluate", "aee:test"]),

  worker("worker-23", "Architecture Optimizer", "evolution_optimization", "architecture optimization proposals", ["aee:read", "aee:analyze", "aee:code_review"], "proposal"),
  worker("worker-24", "Code Optimizer", "evolution_optimization", "code quality and bounded optimization proposals", ["aee:read", "aee:code_review", "aee:test"], "proposal"),
  worker("worker-25", "Evolution Planner", "evolution_optimization", "version lineage and evolution planning", ["aee:read", "aee:plan", "aee:evaluate"], "proposal"),

  worker("worker-26", "Security Auditor", "cybersecurity", "security control and attack-surface audits", ["aee:read", "aee:security_audit", "aee:analyze"]),
  worker("worker-27", "Vulnerability Analyst", "cybersecurity", "vulnerability triage and remediation analysis", ["aee:read", "aee:security_audit"]),
  worker("worker-28", "Defense Engineer", "cybersecurity", "defensive architecture and mitigation proposals", ["aee:read", "aee:security_audit", "aee:plan"], "proposal"),

  worker("worker-29", "Recovery Specialist", "recovery_audit", "recovery diagnosis and bounded recovery planning", ["aee:read", "aee:analyze"], "proposal"),
  worker("worker-30", "Independent Auditor", "recovery_audit", "independent evidence and audit review", ["aee:read", "aee:evaluate", "aee:memory:read"], "proposal"),
] as const;

export function getAeeWorker(workerId: string): AeeWorkerDefinition | null {
  return AEE_WORKERS.find((entry) => entry.id === workerId) ?? null;
}
