export type AeeMode = "disabled" | "advisory" | "guarded";
export type AeeStatus = "idle" | "coordinating" | "blocked" | "degraded";
export type AeeEngineId =
  | "atomic_core" | "memory" | "learning" | "research" | "optimization"
  | "training" | "experiment" | "evaluation" | "evolution" | "recovery";
export type AeeRunStatus = "planned" | "blocked" | "approval_required" | "simulated_local" | "completed_local" | "failed";
export type GateResult = "allow" | "block" | "approval_required";

export interface AeeActionRequest {
  engine: AeeEngineId;
  action: string;
  payload?: Record<string, unknown>;
  requestedBy: string;
  dryRun?: boolean;
}

export interface PolicyGateDecision {
  gate: "safety" | "integrity" | "budget" | "compatibility" | "quality" | "approval";
  result: GateResult;
  reason: string;
  immutable: boolean;
}

export interface AeeEngineDescriptor {
  id: AeeEngineId;
  name: string;
  status: "base_local" | "planned";
  integratesGpuBridge?: boolean;
  notes: string;
}
