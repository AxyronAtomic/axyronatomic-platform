export type BridgeProvider = "onlinegpu" | "colab" | "kaggle" | "runpod_training" | "local" | "other";
export type WorkerStatus = "pending" | "registered" | "active" | "stale" | "disconnected" | "revoked";
export type TrainingJobStatus = "draft" | "queued" | "assigned" | "running" | "checkpointing" | "paused" | "completed" | "failed" | "canceled" | "recoverable";
export type BridgeReadiness = "simulated" | "prepared" | "connected" | "validated_real_session";

export interface HardwareInfo {
  gpuName?: string; gpuCount?: number; vramMb?: number; cudaVersion?: string; driverVersion?: string;
  torchVersion?: string; pythonVersion?: string; platform?: string; availability?: "ephemeral" | "reserved" | "unknown";
}

export interface NativeModelConfig {
  architecture: string; // explicit, from-scratch/random init only
  init: "random";
  parameterCountTarget?: string;
  tokenizer: { strategy: "train_new" | "existing_config"; name?: string; config?: Record<string, unknown> };
  corpus: { id: string; uri?: string; description?: string; hash?: string };
  training: {
    objective: string; maxSteps?: number; batchSize?: number; gradientAccumulation?: number; gradientCheckpointing?: boolean;
    optimizer?: string; learningRate?: number; scheduler?: string; precision?: string; checkpointEverySteps?: number;
    evaluationEverySteps?: number; [k: string]: unknown;
  };
  forbiddenBaseWeights?: string[];
}

export interface BridgeWorkerSession {
  id: string; provider: BridgeProvider; label: string; status: WorkerStatus; readiness: BridgeReadiness;
  hardware: HardwareInfo; capabilities: string[]; lastHeartbeatAt?: string; tokenExpiresAt?: string;
}

export interface WorkerCredential { workerSessionId: string; tokenHash: string; expiresAt: Date; revokedAt?: Date; rotatedAt?: Date }
export interface JobAuthorization { jobId: string; workerSessionId: string; expiresAt: Date; allowedActions: Array<"poll" | "heartbeat" | "report" | "checkpoint" | "complete" | "fail">; }

export interface BridgeProtocolEnvelope<T = unknown> {
  protocol: "axyron.gpu-bridge.v1"; type: string; requestId: string; nonce: string; ts: string;
  workerSessionId: string; jobId?: string; payload: T; signature?: string;
}

export interface TrainingCheckpointManifest {
  checkpointId: string; jobId: string; step?: number; objectKey: string; sha256: string; bytes: number;
  createdAt: string; parts?: Array<{ index: number; sha256: string; bytes: number }>; resumable: boolean;
}
