import type { JobRequest, OrchestratorConfig, ProviderAdapter, ProviderName, ProviderQuote } from "./types.ts";
export * from "./types.ts";
export * from "./adapters/dry-run.ts";
export * from "./adapters/runpod.ts";
export * from "./adapters/modal.ts";

export class GpuOrchestrator {
  constructor(private adapters: ProviderAdapter[], private cfg: OrchestratorConfig) {}
  getAdapters() { return this.adapters.map(a => a.name); }
  validate(req: JobRequest): string | null {
    if (!req.prompt?.trim()) return "prompt_required";
    if (req.prompt.length > (this.cfg.maxPromptChars ?? 24000)) return "prompt_too_large";
    if (req.maxTokens > (this.cfg.maxTokens ?? 2048)) return "max_tokens_too_large";
    if (req.contextTokens && req.contextTokens > 131072) return "context_request_unverified"; // tokenizer max declared; effective runtime context not benchmarked
    return null;
  }
  async select(req: JobRequest): Promise<ProviderQuote | null> {
    const quotes = (await Promise.all(this.adapters.map(a => a.quote(req)))).filter(q => q.compatible);
    quotes.sort((a, b) => a.estimatedCredits - b.estimatedCredits || a.estimatedSeconds - b.estimatedSeconds);
    return quotes[0] || null;
  }
  async run(req: JobRequest, reservedCredits: number): Promise<{ status: "blocked" | "submitted" | "not_configured"; provider?: ProviderName; reason: string; providerJobId?: string; endpoint?: string }> {
    const validation = this.validate(req);
    if (validation) return { status: "blocked", reason: validation };
    const quote = await this.select(req);
    if (!quote) return { status: "not_configured", reason: "no_compatible_provider_configured" };
    if (reservedCredits < quote.estimatedCredits) return { status: "blocked", provider: quote.provider, reason: "insufficient_reserved_credits" };
    if (quote.estimatedCredits > this.cfg.operationalCreditBudget) return { status: "blocked", provider: quote.provider, reason: "over_operational_budget" };
    if (!this.cfg.allowPaidExecution) return { status: "blocked", provider: quote.provider, reason: "paid_execution_not_authorized" };
    const adapter = this.adapters.find(a => a.name === quote.provider)!;
    const started = await adapter.start(req);
    return { status: "submitted", provider: quote.provider, providerJobId: started.providerJobId, endpoint: started.endpoint, reason: "submitted" };
  }
}
