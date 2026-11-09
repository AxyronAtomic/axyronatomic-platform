export type BridgeProvider = "colab" | "kaggle" | "runpod_training" | "local" | "other";
export type WorkerStatus = "pending" | "registered" | "active" | "stale" | "disconnected" | "revoked";
export type TrainingJobStatus = "draft" | "queued" | "assigned" | "running" | "checkpointing" | "paused" | "completed" | "failed" | "canceled" | "recoverable";

export interface HardwareInfo {
  gpuName?: string;
  gpuCount?: number;
  vramMb?: number;
  cudaVersion?: string;
  driverVersion?: string;
  torchVersion?: string;
  pythonVersion?: string;
  platform?: string;
  availability?: "ephemeral" | "reserved" | "unknown";
}

export interface NativeModelConfig {
  architecture: string; // explicit, user-defined; from-scratch/random init only
  init: "random";
  parameterCountTarget?: string;
  tokenizer: { strategy: "train_new" | "existing_config"; name?: string; config?: Record<string, unknown> };
  corpus: { id: string; uri?: string; description?: string; hash?: string };
  training: { objective: string; maxSteps?: number; batchSize?: number; learningRate?: number; precision?: string; checkpointEverySteps?: number; [k: string]: unknown };
  forbiddenBaseWeights?: string[]; // must not include Qwen/DeepSeek/ATOMIC 1.1 as init
}

export interface BridgeWorkerSession {
  id: string;
  provider: BridgeProvider;
  label: string;
  status: WorkerStatus;
  hardware: HardwareInfo;
  capabilities: string[];
  lastHeartbeatAt?: string;
}

export interface TrainingExperiment {
  id: string;
  name: string;
  status: "draft" | "active" | "completed" | "failed";
  modelConfig: NativeModelConfig;
  notes?: string;
}

export interface TrainingJob {
  id: string;
  experimentId: string;
  workerSessionId?: string;
  status: TrainingJobStatus;
  config: NativeModelConfig;
  metrics: Record<string, unknown>;
  lastCheckpointId?: string;
  error?: string;
}

export interface CheckpointRecord {
  id: string;
  jobId: string;
  step?: number;
  uri?: string;
  sha256?: string;
  bytes?: number;
  verified: boolean;
  transferred: boolean;
}
