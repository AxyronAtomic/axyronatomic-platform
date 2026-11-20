import type { JobRequest, ProviderAdapter, ProviderName, ProviderQuote, ProviderStartResult } from "../types.ts";
export class DryRunAdapter implements ProviderAdapter {
  constructor(public name: ProviderName, private reason = "adapter_not_configured_no_verified_model_requirements") {}
  async quote(_req: JobRequest): Promise<ProviderQuote> { return { provider: this.name, compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: this.reason }; }
  async start(_req: JobRequest): Promise<ProviderStartResult> { throw new Error("adapter_not_configured"); }
  async cancel(): Promise<void> {}
}
