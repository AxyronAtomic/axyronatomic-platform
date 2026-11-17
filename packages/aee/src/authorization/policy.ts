import type { AuthorizationRisk } from "@axyron/aee-contracts";
import type { AeeEngineId } from "../types.ts";

export interface AuthorizationActionPolicy {
  engine: AeeEngineId;
  action: string;
  permission: string;
  risk: AuthorizationRisk;
  resourceType: string;
  approvalsRequired: number;
  description: string;
}

function normalizeAction(action: string): string {
  return action.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function policy(
  engine: AeeEngineId,
  actions: string[],
  risk: AuthorizationRisk,
  resourceType: string,
  description: string,
): AuthorizationActionPolicy[] {
  const approvals = risk === "sensitive" ? 2 : risk === "local_write" ? 1 : 0;
  const permission = risk === "read" ? "aee:read" : `aee:${engine}:${risk}`;
  return actions.map((action) => ({
    engine,
    action: normalizeAction(action),
    permission,
    risk,
    resourceType,
    approvalsRequired: approvals,
    description,
  }));
}

const POLICIES: AuthorizationActionPolicy[] = [
  ...policy("atomic_core", ["inspect", "status", "summary", "list"], "read", "aee_core", "Read core state."),
  ...policy("atomic_core", ["set_mode", "coordinate", "cycle_create", "cycle_advance", "cycle_pause", "cycle_resume", "cycle_cancel"], "sensitive", "aee_core", "Change or coordinate the AEE core."),
  ...policy("atomic_core", [
    "objective_submit", "objective_run", "objective_pause", "objective_resume", "objective_cancel",
    "worker_message_send",
  ], "local_write", "aee_objective", "Submit or coordinate governed AEE objectives (local, no real side effects)."),
  ...policy("atomic_core", [
    "autonomous_cycles_run", "objective_supervise",
  ], "local_write", "aee_orchestration", "Run bounded governed autonomous cycles (local, no real side effects)."),
  ...policy("atomic_core", [
    "worker_register", "worker_enable", "worker_suspend", "worker_retire",
    "worker_task_enqueue", "worker_task_complete", "worker_dispatch",
  ], "sensitive", "aee_worker", "Change worker lifecycle or authorize worker task execution."),
  ...policy("memory", ["inspect", "read", "list", "get"], "read", "aee_memory", "Read local memory."),
  ...policy("memory", ["put", "write"], "local_write", "aee_memory", "Write local memory."),
  ...policy("learning", ["inspect", "list"], "read", "aee_learning", "Read learning state."),
  ...policy("learning", ["learn", "update"], "local_write", "aee_learning", "Record a local learning result."),
  ...policy("research", ["inspect_sources", "inspect", "list", "read"], "read", "aee_research", "Read research records."),
  ...policy("research", ["record", "ingest", "crawl"], "local_write", "aee_research", "Record governed research locally."),
  ...policy("optimization", ["inspect", "list"], "read", "aee_optimization", "Read optimization proposals."),
  ...policy("optimization", ["plan", "propose"], "local_write", "aee_optimization", "Create a bounded local optimization plan."),
  ...policy("training", ["inspect_gpu_bridge", "inspect", "list"], "read", "aee_training", "Inspect training proposals and GPU boundary."),
  ...policy("training", ["prepare_training_plan", "prepare", "plan"], "local_write", "aee_training", "Prepare a non-executing training plan."),
  ...policy("training", ["real_training", "start_real_training", "execute"], "real_effect", "aee_training", "Blocked: real training is not authorized by this service."),
  ...policy("experiment", ["inspect", "list"], "read", "aee_experiment", "Read experiment state."),
  ...policy("experiment", ["prepare_experiment", "create_plan", "plan"], "local_write", "aee_experiment", "Prepare a local experiment plan."),
  ...policy("experiment", ["execute", "real_execute"], "real_effect", "aee_experiment", "Blocked: real experiment execution is not authorized."),
  ...policy("evaluation", ["inspect", "list"], "read", "aee_evaluation", "Read evaluations."),
  ...policy("evaluation", ["record", "evaluate"], "local_write", "aee_evaluation", "Record local evaluation evidence."),
  ...policy("evolution", ["inspect", "list"], "read", "aee_evolution", "Read evolution versions."),
  ...policy("evolution", ["register_version", "register"], "local_write", "aee_evolution", "Register a candidate version."),
  ...policy("evolution", ["promote_candidate", "promote"], "sensitive", "aee_evolution", "Promote a candidate only after evidence verification."),
  ...policy("evolution", ["promote_production", "publish", "release"], "real_effect", "aee_evolution", "Blocked: production promotion/publication is not authorized."),
  ...policy("recovery", ["inspect", "list"], "read", "aee_recovery", "Read recovery records."),
  ...policy("recovery", ["diagnose", "plan"], "local_write", "aee_recovery", "Create a local recovery plan."),
  ...policy("recovery", ["execute", "real_recovery", "restart"], "real_effect", "aee_recovery", "Blocked: real infrastructure recovery is not authorized."),
];

const INDEX = new Map(POLICIES.map((entry) => [`${entry.engine}:${entry.action}`, entry]));

export function resolveActionPolicy(engine: string, action: string): AuthorizationActionPolicy | null {
  return INDEX.get(`${engine}:${normalizeAction(action)}`) ?? null;
}

export function listActionPolicies(): readonly AuthorizationActionPolicy[] {
  return POLICIES;
}

const ROLE_PERMISSIONS: Record<string, readonly string[]> = {
  admin: ["aee:read", "aee:request", "aee:approve", "aee:grant", "aee:audit"],
  user: [],
};

export function roleHasPermission(role: string, permission: string): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}
