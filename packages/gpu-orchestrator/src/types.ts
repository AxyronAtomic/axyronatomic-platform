export type ProviderName = "onlinegpu";

export interface JobRequest {
  userId: string;
  modelRef: string;
  modelSha256: string;
  prompt: string;
  maxTokens: number;
  contextTokens?: number;
  temperature?: number;
  stream?: boolean;
  /**
   * Stable, caller-owned key (e.g. the durable DB job id). Required by
   * GpuOrchestrator.run() before any provider submission so that a submission
   * whose outcome is unknown can be reconciled instead of duplicated.
   */
  idempotencyKey?: string;
}

export interface ProviderQuote {
  provider: ProviderName;
  compatible: boolean;
  estimatedCredits: number;
  estimatedSeconds: number;
  vramGb?: number;
  region?: string;
  reason?: string;
}

export interface ProviderStartResult {
  providerJobId: string;
  endpoint?: string;
  status?: string;
}

export interface ProviderStatusResult {
  status: string;
  output?: unknown;
  error?: string;
  raw?: unknown;
}

export interface ProviderAdapter {
  name: ProviderName;
  quote(req: JobRequest): Promise<ProviderQuote>;
  /** Adapters SHOULD forward req.idempotencyKey to the provider when supported. */
  start(req: JobRequest): Promise<ProviderStartResult>;
  cancel(providerJobId: string): Promise<void>;
  getStatus?(providerJobId: string): Promise<ProviderStatusResult>;
  getResult?(providerJobId: string): Promise<ProviderStatusResult>;
  /** Optional: look up a job previously submitted with this idempotency key. */
  findByIdempotencyKey?(idempotencyKey: string): Promise<ProviderStartResult | null>;
}

export interface OrchestratorEvent {
  event: string;
  provider?: string;
  idempotencyKey?: string;
  /** Error class name only. Never put messages, prompts or secrets here. */
  error?: string;
}

export interface OrchestratorConfig {
  operationalCreditBudget: number;
  allowPaidExecution: boolean;
  /** Exact immutable artifact identity approved for commercial inference. */
  authorizedModelRef?: string;
  authorizedModelSha256?: string;
  maxPromptChars?: number;
  maxTokens?: number;
  /** Optional structured-event sink (logs/metrics). Must not throw; errors are swallowed. */
  onEvent?: (e: OrchestratorEvent) => void;
}
