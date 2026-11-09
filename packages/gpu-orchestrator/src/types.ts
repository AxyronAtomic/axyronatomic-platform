export type ProviderName = "runpod" | "modal" | "other";

export interface JobRequest {
  userId: string;
  modelRef: string;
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
}

export interface ProviderAdapter {
  name: ProviderName;
  quote(req: JobRequest): Promise<ProviderQuote>;
  start(req: JobRequest): Promise<ProviderStartResult>;
  cancel(providerJobId: string): Promise<void>;
  getStatus?(providerJobId: string): Promise<{ status: string; output?: unknown; error?: string }>;
}

export interface OrchestratorConfig {
  operationalCreditBudget: number;
  allowPaidExecution: boolean;
  maxPromptChars?: number;
  maxTokens?: number;
}
