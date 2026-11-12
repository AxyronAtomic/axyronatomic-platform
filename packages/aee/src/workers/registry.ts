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
  return { id, name, team, specialty, capabilities, risk, prohibited: NEVER };
}

/** Static least-privilege catalogue. Registration does not enable execution. */
export const AEE_WORKERS: readonly AeeWorkerDefinition[] = [
  worker("worker-01", "Core Coordinator", "core_governance", "task decomposition and dependency planning", ["aee:read", "aee:plan"]),
  worker("worker-02", "Governance Analyst", "core_governance", "policy and governance analysis", ["aee:read", "aee:analyze"]),
  worker("worker-03", "Authorization Analyst", "core_governance", "authorization scope review", ["aee:read", "aee:analyze"]),
  worker("worker-04", "Evidence Custodian", "core_governance", "evidence provenance and integrity", ["aee:read", "aee:evaluate"]),
  worker("worker-05", "Audit Recorder", "core_governance", "audit trail completeness", ["aee:read", "aee:memory:read"]),
  worker("worker-06", "Security Threat Analyst", "security", "threat modeling and attack-surface analysis", ["aee:read", "aee:analyze", "aee:security_audit"]),
  worker("worker-07", "Vulnerability Analyst", "security", "static vulnerability triage", ["aee:read", "aee:security_audit"]),
  worker("worker-08", "Dependency Auditor", "security", "dependency and supply-chain review", ["aee:read", "aee:security_audit"]),
  worker("worker-09", "Secure Code Reviewer", "security", "secure coding review", ["aee:read", "aee:code_review"]),
  worker("worker-10", "Incident Analyst", "security", "incident evidence analysis", ["aee:read", "aee:analyze"]),
  worker("worker-11", "Architecture Engineer", "software_engineering", "system architecture and interfaces", ["aee:read", "aee:plan", "aee:analyze"]),
  worker("worker-12", "Backend Engineer", "software_engineering", "backend implementation proposals", ["aee:read", "aee:code_review"], "proposal"),
  worker("worker-13", "Frontend Engineer", "software_engineering", "frontend implementation proposals", ["aee:read", "aee:code_review"], "proposal"),
  worker("worker-14", "Database Engineer", "software_engineering", "schema and persistence review", ["aee:read", "aee:analyze", "aee:test"]),
  worker("worker-15", "Integration Engineer", "software_engineering", "service and API integration", ["aee:read", "aee:code_review", "aee:test"]),
  worker("worker-16", "Test Engineer", "software_engineering", "test design and failure analysis", ["aee:read", "aee:test"]),
  worker("worker-17", "Performance Engineer", "software_engineering", "profiling and optimization analysis", ["aee:read", "aee:analyze", "aee:test"]),
  worker("worker-18", "Reliability Engineer", "software_engineering", "resilience and recovery design", ["aee:read", "aee:analyze"]),
  worker("worker-19", "Documentation Engineer", "software_engineering", "technical documentation and traceability", ["aee:read", "aee:memory:read"]),
  worker("worker-20", "Code Quality Reviewer", "software_engineering", "maintainability and standards review", ["aee:read", "aee:code_review"]),
  worker("worker-21", "Reasoning Analyst", "reasoning", "multi-step reasoning and decomposition", ["aee:read", "aee:plan", "aee:analyze"]),
  worker("worker-22", "Decision Analyst", "reasoning", "decision matrices and trade-off analysis", ["aee:read", "aee:analyze"]),
  worker("worker-23", "Planning Specialist", "reasoning", "milestone and dependency planning", ["aee:read", "aee:plan"]),
  worker("worker-24", "Consistency Reviewer", "reasoning", "cross-artifact consistency checks", ["aee:read", "aee:evaluate"]),
  worker("worker-25", "Research Specialist", "research_evaluation", "source discovery and synthesis", ["aee:read", "aee:research"]),
  worker("worker-26", "Benchmark Designer", "research_evaluation", "benchmark protocol design", ["aee:read", "aee:evaluate"]),
  worker("worker-27", "Evaluation Analyst", "research_evaluation", "evaluation result analysis", ["aee:read", "aee:evaluate"]),
  worker("worker-28", "Training Data Curator", "training_operations", "dataset quality and provenance", ["aee:read", "aee:training:prepare"]),
  worker("worker-29", "Training Monitor", "training_operations", "read-only training telemetry", ["aee:read", "aee:training:monitor"]),
  worker("worker-30", "Memory Steward", "training_operations", "controlled knowledge curation proposals", ["aee:read", "aee:memory:read", "aee:memory:write"], "proposal"),
] as const;

export function getAeeWorker(workerId: string): AeeWorkerDefinition | null {
  return AEE_WORKERS.find((entry) => entry.id === workerId) ?? null;
}
