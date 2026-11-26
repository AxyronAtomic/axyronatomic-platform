/** Governed contracts for the 30-worker AEE execution layer. */
/** Canonical ten-team architecture from the approved 30-worker plan. */
export const AEE_WORKER_TEAMS = [
  "coordination_central_intelligence",
  "memory_knowledge",
  "research",
  "autonomous_learning",
  "model_training",
  "experimentation",
  "evaluation",
  "evolution_optimization",
  "cybersecurity",
  "recovery_audit",
] as const;

/** Legacy labels remain accepted for already-persisted worker definitions. */
export const AEE_WORKER_LEGACY_TEAMS = [
  "core_governance", "security", "software_engineering", "reasoning",
  "research_evaluation", "training_operations",
] as const;
export type AeeWorkerTeam =
  | typeof AEE_WORKER_TEAMS[number]
  | typeof AEE_WORKER_LEGACY_TEAMS[number];

export const AEE_WORKER_CAPABILITIES = [
  "aee:read", "aee:plan", "aee:research", "aee:analyze",
  "aee:code_review", "aee:test", "aee:security_audit",
  "aee:memory:read", "aee:memory:write", "aee:evaluate",
  "aee:training:prepare", "aee:training:monitor",
  "aee:governance:propose", "aee:governance:approve",
] as const;
export type AeeWorkerCapability = typeof AEE_WORKER_CAPABILITIES[number];

export type AeeWorkerRisk = "read_only" | "proposal" | "controlled_write";
export type AeeWorkerStatus = "registered" | "enabled" | "suspended" | "retired";

export interface AeeWorkerDefinition {
  id: string;
  name: string;
  team: AeeWorkerTeam;
  specialty: string;
  capabilities: readonly AeeWorkerCapability[];
  risk: AeeWorkerRisk;
  /** Worker definitions never grant infrastructure, deployment, GPU or publication authority. */
  prohibited: readonly ["infra:mutate", "gpu:provision", "production:deploy", "model:publish"];
}

export interface AeeWorkerTask {
  id: string;
  type: string;
  requiredCapabilities: readonly AeeWorkerCapability[];
  risk: AeeWorkerRisk;
  payload: Readonly<Record<string, unknown>>;
  createdAt: Date;
  deadlineAt: Date;
}

export interface AeeWorkerAssignment {
  taskId: string;
  workerId: string;
  assignedAt: Date;
  leaseExpiresAt: Date;
  fencingToken: number;
}

export type AeeWorkerDispatchDecision =
  | { allowed: true; reason: "capabilities_satisfied"; workerId: string }
  | { allowed: false; reason: "worker_not_enabled" | "risk_escalation" | "missing_capability" | "invalid_lease" };

const RISK_RANK: Record<AeeWorkerRisk, number> = {
  read_only: 0,
  proposal: 1,
  controlled_write: 2,
};

/** Pure policy check. It does not persist, authorize, or dispatch a task. */
export function evaluateAeeWorkerAssignment(input: {
  worker: AeeWorkerDefinition;
  status: AeeWorkerStatus;
  task: AeeWorkerTask;
  now: Date;
  leaseExpiresAt: Date;
}): AeeWorkerDispatchDecision {
  const { worker, status, task, now, leaseExpiresAt } = input;
  if (status !== "enabled") return { allowed: false, reason: "worker_not_enabled" };
  // TypeScript types do not protect this policy boundary from persisted or
  // externally supplied runtime data. Validate object identity before any
  // property access so a null worker/task fails closed instead of throwing.
  if (!worker || typeof worker !== "object" || typeof worker.id !== "string" || !worker.id.trim()
    || !task || typeof task !== "object" || !Array.isArray(task.requiredCapabilities)
    || !Array.isArray(worker.capabilities)) {
    return { allowed: false, reason: "missing_capability" };
  }
  // Unknown risk labels must fail closed.
  if (!Object.hasOwn(RISK_RANK, task.risk) || !Object.hasOwn(RISK_RANK, worker.risk)
    || RISK_RANK[task.risk] > RISK_RANK[worker.risk]) {
    return { allowed: false, reason: "risk_escalation" };
  }
  // Iterate rather than using Array#some: sparse arrays skip holes in callbacks.
  for (const capability of task.requiredCapabilities) {
    if (typeof capability !== "string" || !worker.capabilities.includes(capability)) {
      return { allowed: false, reason: "missing_capability" };
    }
  }
  const timeOf = (value: unknown): number => {
    if (!(value instanceof Date)) return Number.NaN;
    try { return Date.prototype.getTime.call(value); } catch { return Number.NaN; }
  };
  const nowMs = timeOf(now);
  const deadlineMs = timeOf(task.deadlineAt);
  const leaseMs = timeOf(leaseExpiresAt);
  if (!Number.isFinite(nowMs) || !Number.isFinite(deadlineMs) || !Number.isFinite(leaseMs)
    || deadlineMs <= nowMs || leaseMs <= nowMs || leaseMs > deadlineMs) {
    return { allowed: false, reason: "invalid_lease" };
  }
  return { allowed: true, reason: "capabilities_satisfied", workerId: worker.id };
}
