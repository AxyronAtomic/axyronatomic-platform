import type { JobRequest, OrchestratorConfig, ProviderAdapter, ProviderName, ProviderQuote } from "./types.ts";
export * from "./types.ts";
export * from "./adapters/dry-run.ts";

export type ProviderLifecycleStatus = "not_configured" | "blocked" | "submitted" | "queued" | "running" | "succeeded" | "failed" | "canceled" | "timed_out" | "unknown";

export async function normalizeProviderStatus(adapter: ProviderAdapter | undefined, providerJobId: string | undefined): Promise<{ lifecycle: ProviderLifecycleStatus; raw?: string; output?: unknown; error?: string }> {
  if (!adapter || !providerJobId || !adapter.getStatus) return { lifecycle: "unknown", error: "status_not_available" };
  try {
    const s = await adapter.getStatus(providerJobId);
    const raw = String(s.status || "unknown").toLowerCase();
    if (/success|succeeded|completed|complete|done/.test(raw)) return { lifecycle: "succeeded", raw, output: s.output };
    if (/fail|error/.test(raw)) return { lifecycle: "failed", raw, output: s.output, error: s.error || "provider_failed" };
    if (/cancel/.test(raw)) return { lifecycle: "canceled", raw, output: s.output, error: s.error };
    if (/timeout|timed_out/.test(raw)) return { lifecycle: "timed_out", raw, output: s.output, error: s.error };
    if (/run/.test(raw)) return { lifecycle: "running", raw, output: s.output };
    if (/queue|pending|submitted/.test(raw)) return { lifecycle: "queued", raw, output: s.output };
    if (/not_configured/.test(raw)) return { lifecycle: "not_configured", raw, error: s.error };
    return { lifecycle: "unknown", raw, output: s.output, error: s.error };
  } catch (e) {
    return { lifecycle: "unknown", error: e instanceof Error ? e.message : String(e) };
  }
}

export class GpuOrchestrator {
  constructor(private adapters: ProviderAdapter[], private cfg: OrchestratorConfig) {
    // Only explicitly supported production providers participate in selection.
    this.adapters = adapters.filter(a => a.name === "gpu.ai" || a.name === "nanogpt");
  }
  getAdapters() { return this.adapters.map(a => a.name); }
  getAdapter(name?: string) { return this.adapters.find(a => a.name === name); }
  validate(req: JobRequest): string | null {
    if (!this.cfg.authorizedModelRef?.trim() || !this.cfg.authorizedModelSha256 || !this.cfg.authorizedModelRevision?.trim()) return "authorized_model_artifact_not_configured";
    if (!/^[a-f0-9]{64}$/i.test(this.cfg.authorizedModelSha256)) return "authorized_model_digest_invalid";
    if (req.modelRef !== this.cfg.authorizedModelRef) return "model_ref_not_authorized";
    if (req.modelRevision !== this.cfg.authorizedModelRevision) return "model_revision_not_authorized";
    if (!/^[a-f0-9]{64}$/i.test(req.modelSha256) || req.modelSha256 !== this.cfg.authorizedModelSha256) return "model_artifact_digest_mismatch";
    if (typeof req.prompt !== "string" || !req.prompt.trim()) return "prompt_required";
    if (req.prompt.length > (this.cfg.maxPromptChars ?? 16384)) return "prompt_too_large";
    if (!Number.isSafeInteger(req.maxTokens) || req.maxTokens < 1) return "max_tokens_invalid";
    if (req.maxTokens > (this.cfg.maxTokens ?? 256)) return "max_tokens_too_large";
    if (req.temperature !== undefined && (!Number.isFinite(req.temperature) || req.temperature <= 0 || req.temperature > 2)) return "temperature_invalid";
    if (req.contextTokens !== undefined && (!Number.isSafeInteger(req.contextTokens) || req.contextTokens < 1 || req.contextTokens > 2048)) return "context_request_unverified"; // tokenizer max declared; effective runtime context not benchmarked
    return null;
  }
  async select(req: JobRequest): Promise<ProviderQuote | null> {
    const quotes = (await Promise.all(this.adapters.map(async a => {
      try { return await a.quote(req); }
      catch { return { provider: a.name, compatible: false, estimatedCredits: 0, estimatedSeconds: 0, reason: "provider_quote_failed" } as ProviderQuote; }
    }))).filter(q => q.compatible && (q.provider === "gpu.ai" || q.provider === "nanogpt") && (!req.providerModelId || q.provider === "nanogpt"));
    quotes.sort((a, b) => a.estimatedCredits - b.estimatedCredits || a.estimatedSeconds - b.estimatedSeconds);
    return quotes[0] || null;
  }
  async run(req: JobRequest, reservedCredits: number): Promise<{ status: "blocked" | "submitted" | "not_configured" | "unknown"; provider?: ProviderName; reason: string; providerJobId?: string; requestId?: string; costUsd?: number; usage?: unknown; errorCode?: string; endpoint?: string; completed?: boolean; output?: unknown; consumedCredits?: number }> {
    const validation = this.validate(req);
    if (validation) return { status: "blocked", reason: validation };
    const quote = await this.select(req);
    if (!quote) return { status: "not_configured", reason: "no_compatible_provider_configured" };
    if (reservedCredits < quote.estimatedCredits) return { status: "blocked", provider: quote.provider, reason: "insufficient_reserved_credits" };
    if (quote.estimatedCredits > this.cfg.operationalCreditBudget) return { status: "blocked", provider: quote.provider, reason: "over_operational_budget" };
    if (!this.cfg.allowPaidExecution) return { status: "blocked", provider: quote.provider, reason: "paid_execution_not_authorized" };
    const adapter = this.adapters.find(a => a.name === quote.provider)!;
    try {
      const started = await adapter.start(req);
      if (!started.providerJobId?.trim()) {
        return { status: "blocked", provider: quote.provider, reason: "provider_submission_missing_reference" };
      }
      return { status: "submitted", provider: quote.provider, providerJobId: started.providerJobId, endpoint: started.endpoint, reason: "submitted", completed: started.completed, output: started.output, consumedCredits: started.consumedCredits };
    } catch (error) {
      // A provider may have accepted and billed a request even if the response
      // lacks a usable result/receipt. Preserve correlation metadata and fail
      // closed; callers must not release the reservation as if no request ran.
      const failure = error as {
        requestId?: unknown; providerJobId?: unknown; costUsd?: unknown;
        usage?: unknown; code?: unknown;
      };
      return {
        status: "unknown",
        provider: quote.provider,
        reason: "provider_submission_outcome_unknown",
        ...(typeof failure.providerJobId === "string" ? { providerJobId: failure.providerJobId } : {}),
        ...(typeof failure.requestId === "string" ? { requestId: failure.requestId } : {}),
        ...(typeof failure.costUsd === "number" && Number.isFinite(failure.costUsd) ? { costUsd: failure.costUsd } : {}),
        ...(failure.usage && typeof failure.usage === "object" ? { usage: failure.usage } : {}),
        ...(typeof failure.code === "string" ? { errorCode: failure.code } : {}),
      };
    }
  }
}
