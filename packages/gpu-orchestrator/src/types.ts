export type ProviderName = "gpu.ai" | "nanogpt";

export interface JobRequest {
  userId: string;
  modelRef: string;
  modelSha256: string;
  modelRevision: string;
  /** User-selected NanoGPT text model; omitted for configured automatic routing. */
  providerModelId?: string;
  prompt: string;
  maxTokens: number;
  contextTokens?: number;
  temperature?: number;
  stream?: boolean;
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
  /** Synchronous providers may return a confirmed result immediately. */
  completed?: boolean;
  output?: unknown;
  consumedCredits?: number;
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
  start(req: JobRequest): Promise<ProviderStartResult>;
  cancel(providerJobId: string): Promise<void>;
  getStatus?(providerJobId: string): Promise<ProviderStatusResult>;
  getResult?(providerJobId: string): Promise<ProviderStatusResult>;
}

export interface OrchestratorConfig {
  operationalCreditBudget: number;
  allowPaidExecution: boolean;
  /** Exact immutable artifact identity approved for commercial inference. */
  authorizedModelRef?: string;
  authorizedModelSha256?: string;
  authorizedModelRevision?: string;
  maxPromptChars?: number;
  maxTokens?: number;
}
