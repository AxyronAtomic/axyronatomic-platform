export type ProviderName = "runpod" | "modal" | "other";
export interface JobRequest { userId: string; modelRef: string; prompt: string; maxTokens: number; contextTokens?: number; }
export interface ProviderQuote { provider: ProviderName; compatible: boolean; estimatedCredits: number; estimatedSeconds: number; vramGb?: number; region?: string; reason?: string; }
export interface ProviderAdapter { name: ProviderName; quote(req: JobRequest): Promise<ProviderQuote>; start(req: JobRequest): Promise<{ providerJobId: string }>; cancel(providerJobId: string): Promise<void>; }
export interface OrchestratorConfig { operationalCreditBudget: number; allowPaidExecution: boolean; }
export class GpuOrchestrator {
  constructor(private adapters: ProviderAdapter[], private cfg: OrchestratorConfig) {}
  async select(req: JobRequest): Promise<ProviderQuote | null> {
    const quotes = (await Promise.all(this.adapters.map(a => a.quote(req)))).filter(q => q.compatible);
    quotes.sort((a,b)=>a.estimatedCredits-b.estimatedCredits || a.estimatedSeconds-b.estimatedSeconds);
    return quotes[0] || null;
  }
  async run(req: JobRequest, reservedCredits: number): Promise<{ status: "blocked"|"submitted"|"not_configured"; provider?: ProviderName; reason: string; providerJobId?: string }>{
    const quote = await this.select(req);
    if (!quote) return { status: "not_configured", reason: "no_compatible_provider_configured" };
    if (reservedCredits < quote.estimatedCredits) return { status: "blocked", provider: quote.provider, reason: "insufficient_reserved_credits" };
    if (quote.estimatedCredits > this.cfg.operationalCreditBudget) return { status: "blocked", provider: quote.provider, reason: "over_operational_budget" };
    if (!this.cfg.allowPaidExecution) return { status: "blocked", provider: quote.provider, reason: "paid_execution_not_authorized" };
    const adapter = this.adapters.find(a=>a.name===quote.provider)!;
    const started = await adapter.start(req);
    return { status: "submitted", provider: quote.provider, providerJobId: started.providerJobId, reason: "submitted" };
  }
}
export class DryRunAdapter implements ProviderAdapter {
  name: ProviderName;
  constructor(name: ProviderName) { this.name = name; }
  async quote(): Promise<ProviderQuote> { return { provider: this.name, compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "adapter_not_configured_no_verified_model_requirements" }; }
  async start(): Promise<{ providerJobId: string }> { throw new Error("adapter_not_configured"); }
  async cancel(): Promise<void> {}
}
