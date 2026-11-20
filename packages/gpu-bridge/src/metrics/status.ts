import type { TrainingJobStatus, WorkerStatus, BridgeReadiness } from "../types.ts";
export function readinessForWorker(worker: { status: WorkerStatus; lastHeartbeatAt?: unknown }, realValidated: boolean): BridgeReadiness {
  if (realValidated) return "validated_real_session";
  if (worker.status === "active") return "connected"; // connected to control plane in current environment; still not "validated real session" claim in UI copy
  if (worker.status === "registered") return "prepared";
  return "simulated";
}
export function isTerminalJob(status: TrainingJobStatus) { return ["completed", "failed", "canceled"].includes(status); }
