import type { JobRequest, OrchestratorConfig, OrchestratorEvent, ProviderAdapter, ProviderName, ProviderQuote } from "./types.ts";
export * from "./types.ts";
export * from "./adapters/dry-run.ts";

export type ProviderLifecycleStatus = "not_configured" | "blocked" | "submitted" | "queued" | "running" | "succeeded" | "failed" | "canceled" | "timed_out" | "unknown";

// Exact-match table. Substring/regex matching is unsafe here: "unsuccessful",
// "incomplete" or "completed_with_errors" must never be read as success.
const STATUS_TABLE: Record<string, ProviderLifecycleStatus> = {
  succeeded: "succeeded", success: "succeeded", completed: "succeeded", complete: "succeeded", done: "succeeded",
  failed: "failed", failure: "failed", error: "failed", errored: "failed",
  canceled: "canceled", cancelled: "canceled",
  timed_out: "timed_out", timeout: "timed_out",
  running: "running", in_progress: "running",
  queued: "queued", pending: "queued", submitted: "queued",
  not_configured: "not_configured",
};

export function classifyProviderStatus(raw: unknown): ProviderLifecycleStatus {
  const key = String(raw ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return Object.prototype.hasOwnProperty.call(STATUS_TABLE, key) ? STATUS_TABLE[key]! : "unknown";
}

export async function normalizeProviderStatus(adapter: ProviderAdapter | undefined, providerJobId: string | undefined): Promise<{ lifecycle: ProviderLifecycleStatus; raw?: string; output?: unknown; error?: string }> {
  if (!adapter || !providerJobId || !adapter.getStatus) return { lifecycle: "unknown", error: "status_not_available" };
  try {
    const s = await adapter.getStatus(providerJobId);
    const raw = String(s.status || "unknown").toLowerCase();
    const lifecycle = classifyProviderStatus(s.status);
    switch (lifecycle) {
      case "succeeded":
      case "running":
      case "queued":
        return { lifecycle, raw, output: s.output };
      case "failed":
        return { lifecycle, raw, output: s.output, error: s.error || "provider_failed" };
      default:
        return { lifecycle, raw, output: s.output, error: s.error };
    }
  } catch (e) {
    return { lifecycle: "unknown", error: e instanceof Error ? e.message : String(e) };
  }
}

/** A quote is usable only if its numbers are finite and non-negative (NaN/negative would bypass budget checks). */
export function isValidQuote(q: ProviderQuote | null | undefined): q is ProviderQuote {
  return !!q
    && Number.isFinite(q.estimatedCredits) && q.estimatedCredits >= 0
    && Number.isFinite(q.estimatedSeconds) && q.estimatedSeconds >= 0;
}

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export type RunResult = {
  status: "blocked" | "submitted" | "not_configured";
  provider?: ProviderName;
  reason: string;
  providerJobId?: string;
  endpoint?: string;
  /**
   * True when the provider call may have created a billable job that we hold no
   * reference to. The caller MUST persist idempotencyKey and call
   * reconcileSubmission() before retrying or refunding.
   */
  orphanRisk?: boolean;
  idempotencyKey?: string;
};

export type ReconcileResult = { status: "found" | "not_found" | "unsupported" | "error"; providerJobId?: string; endpoint?: string };

export class GpuOrchestrator {
  constructor(private adapters: ProviderAdapter[], private cfg: OrchestratorConfig) {
    // The first real GPU workload is OnlineGPU-only. Alternative adapters are
    // rejected at construction instead of being considered for selection.
    this.adapters = adapters.filter(a => a.name === "onlinegpu");
  }
  private emit(e: OrchestratorEvent) {
    try { this.cfg.onEvent?.(e); } catch { /* observability must never break execution */ }
  }
  getAdapters() { return this.adapters.map(a => a.name); }
  getAdapter(name?: string) { return this.adapters.find(a => a.name === name); }
  validate(req: JobRequest): string | null {
    if (!this.cfg.authorizedModelRef?.trim() || !this.cfg.authorizedModelSha256) return "authorized_model_artifact_not_configured";
    if (!/^[a-f0-9]{64}$/i.test(this.cfg.authorizedModelSha256)) return "authorized_model_digest_invalid";
    if (req.modelRef !== this.cfg.authorizedModelRef) return "model_ref_not_authorized";
    if (!/^[a-f0-9]{64}$/i.test(req.modelSha256) || req.modelSha256 !== this.cfg.authorizedModelSha256) return "model_artifact_digest_mismatch";
    if (typeof req.prompt !== "string" || !req.prompt.trim()) return "prompt_required";
    if (req.prompt.length > (this.cfg.maxPromptChars ?? 24000)) return "prompt_too_large";
    if (!Number.isSafeInteger(req.maxTokens) || req.maxTokens < 1) return "max_tokens_invalid";
    if (req.maxTokens > (this.cfg.maxTokens ?? 2048)) return "max_tokens_too_large";
    if (req.temperature !== undefined && (!Number.isFinite(req.temperature) || req.temperature < 0 || req.temperature > 2)) return "temperature_invalid";
    if (req.contextTokens !== undefined && (!Number.isSafeInteger(req.contextTokens) || req.contextTokens < 1 || req.contextTokens > 131072)) return "context_request_unverified"; // tokenizer max declared; effective runtime context not benchmarked
    return null;
  }
  async select(req: JobRequest): Promise<ProviderQuote | null> {
    const quotes = (await Promise.all(this.adapters.map(async a => {
      try { return await a.quote(req); }
      catch { this.emit({ event: "provider_quote_failed", provider: a.name }); return null; }
    }))).filter((q): q is ProviderQuote => isValidQuote(q) && q.compatible && q.provider === "onlinegpu");
    quotes.sort((a, b) => a.estimatedCredits - b.estimatedCredits || a.estimatedSeconds - b.estimatedSeconds);
    return quotes[0] || null;
  }
  async run(req: JobRequest, reservedCredits: number): Promise<RunResult> {
    const validation = this.validate(req);
    if (validation) return { status: "blocked", reason: validation };
    const quote = await this.select(req);
    if (!quote) return { status: "not_configured", reason: "no_compatible_provider_configured" };
    // Negated comparisons fail closed on NaN.
    if (!(reservedCredits >= quote.estimatedCredits)) return { status: "blocked", provider: quote.provider, reason: "insufficient_reserved_credits" };
    if (!(quote.estimatedCredits <= this.cfg.operationalCreditBudget)) return { status: "blocked", provider: quote.provider, reason: "over_operational_budget" };
    if (!this.cfg.allowPaidExecution) return { status: "blocked", provider: quote.provider, reason: "paid_execution_not_authorized" };
    const key = req.idempotencyKey;
    if (!key || !IDEMPOTENCY_KEY_RE.test(key)) return { status: "blocked", provider: quote.provider, reason: "idempotency_key_required" };
    const adapter = this.adapters.find(a => a.name === quote.provider)!;
    try {
      const started = await adapter.start(req);
      if (!started?.providerJobId?.trim()) {
        this.emit({ event: "provider_submission_missing_reference", provider: quote.provider, idempotencyKey: key });
        return { status: "blocked", provider: quote.provider, reason: "provider_submission_missing_reference", orphanRisk: true, idempotencyKey: key };
      }
      return { status: "submitted", provider: quote.provider, providerJobId: started.providerJobId, endpoint: started.endpoint, reason: "submitted", idempotencyKey: key };
    } catch (e) {
      // The provider may have accepted the job before the call failed (e.g. timeout).
      // Never claim a submission occurred, but flag the possible orphan for reconciliation.
      this.emit({ event: "provider_submission_failed", provider: quote.provider, idempotencyKey: key, error: e instanceof Error ? e.name : "unknown" });
      return { status: "blocked", provider: quote.provider, reason: "provider_submission_failed", orphanRisk: true, idempotencyKey: key };
    }
  }
  /**
   * Ask the provider whether a job exists for this key. "not_found" is not proof
   * that no job exists (provider eventual consistency); callers should retry
   * with backoff before releasing reserved credits.
   */
  async reconcileSubmission(provider: ProviderName, idempotencyKey: string): Promise<ReconcileResult> {
    const adapter = this.getAdapter(provider);
    if (!adapter?.findByIdempotencyKey) return { status: "unsupported" };
    try {
      const r = await adapter.findByIdempotencyKey(idempotencyKey);
      if (r?.providerJobId?.trim()) return { status: "found", providerJobId: r.providerJobId, endpoint: r.endpoint };
      return { status: "not_found" };
    } catch {
      this.emit({ event: "provider_reconcile_failed", provider, idempotencyKey });
      return { status: "error" };
    }
  }
}
