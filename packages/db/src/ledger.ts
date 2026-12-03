import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { AppDb } from "./client.ts";
import { getSqlite } from "./client.ts";
import { creditLedger, gpuJobs } from "./schema.ts";

export type LedgerType = "grant_subscription" | "grant_purchase" | "reserve" | "consume" | "release" | "refund" | "adjust_admin" | "purchase_plan";
export type LedgerSource = "subscription" | "purchase" | "admin" | "system";
export type InferenceJobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";

export interface LedgerInput { userId: string; type: LedgerType; source: LedgerSource; amount: number; balanceAfter?: number; refType?: string; refId?: string; idempotencyKey?: string; meta?: unknown }
export interface LedgerResult { id: string | null; deduped: boolean; balance: number }

const CREDIT_TYPES = new Set<LedgerType>(["grant_subscription", "grant_purchase", "release", "refund", "adjust_admin"]);
const LIFECYCLE_TYPES = new Set<LedgerType>(["reserve", "consume", "release"]);
const TERMINAL_JOB_STATUSES = new Set<InferenceJobStatus>(["succeeded", "failed", "canceled"]);

function assertAmount(amount: number, type: LedgerType) {
  const valid = Number.isSafeInteger(amount)
    && (type === "adjust_admin" ? amount !== 0 && Math.abs(amount) <= 1000000 : amount >= 0);
  if (!valid) throw new Error("invalid_ledger_amount");
}

function asTx<T>(db: AppDb, fn: () => T): T {
  const sqlite = getSqlite(db);
  if (sqlite?.transaction) return sqlite.transaction(fn).immediate();
  throw new Error("sqlite_transaction_unavailable");
}

function readBalance(db: AppDb, userId: string): number {
  const rows = db.select({ amount: creditLedger.amount, type: creditLedger.type }).from(creditLedger).where(eq(creditLedger.userId, userId)).all();
  let bal = 0;
  for (const r of rows) {
    if (CREDIT_TYPES.has(r.type as LedgerType)) bal += r.amount;
    if (r.type === "reserve" || r.type === "purchase_plan") bal -= r.amount;
    else if (r.type === "consume") bal -= 0; // reserved credits already debited by reserve; consume records actual usage against that reservation
    if (!Number.isSafeInteger(bal)) throw new Error("ledger_balance_exceeds_safe_integer");
  }
  if (bal < 0) throw new Error("ledger_balance_invariant_failed");
  return bal;
}

export function getBalance(db: AppDb, userId: string): number { return readBalance(db, userId); }

function sameOptional(a: string | null | undefined, b: string | null | undefined): boolean {
  return (a ?? null) === (b ?? null);
}

function insertLedgerRaw(db: AppDb, input: LedgerInput): LedgerResult {
  assertAmount(input.amount, input.type);
  return asTx(db, () => {
    if (input.idempotencyKey) {
      const existing = db.select({ id: creditLedger.id, amount: creditLedger.amount, type: creditLedger.type, source: creditLedger.source, userId: creditLedger.userId, refType: creditLedger.refType, refId: creditLedger.refId }).from(creditLedger).where(eq(creditLedger.idempotencyKey, input.idempotencyKey)).get();
      if (existing) {
        if (existing.userId !== input.userId || existing.type !== input.type || existing.source !== input.source || existing.amount !== input.amount || !sameOptional(existing.refType, input.refType) || !sameOptional(existing.refId, input.refId)) throw new Error("idempotency_key_conflict");
        return { id: existing.id, deduped: true, balance: readBalance(db, input.userId) };
      }
    }
    const now = new Date();
    const id = randomUUID();
    const delta = CREDIT_TYPES.has(input.type) ? input.amount : (input.type === "reserve" || input.type === "purchase_plan") ? -input.amount : 0;
    const balanceAfter = input.balanceAfter ?? readBalance(db, input.userId) + delta;
    try {
      db.insert(creditLedger).values({ id, userId: input.userId, type: input.type, source: input.source, amount: input.amount, balanceAfter, refType: input.refType, refId: input.refId, idempotencyKey: input.idempotencyKey, metaJson: input.meta ? JSON.stringify(input.meta) : undefined, createdAt: now }).run();
    } catch (e: any) {
      if (input.idempotencyKey && /UNIQUE|constraint/i.test(String(e?.message || e))) {
        const existing = db.select({ id: creditLedger.id, amount: creditLedger.amount, type: creditLedger.type, source: creditLedger.source, userId: creditLedger.userId, refType: creditLedger.refType, refId: creditLedger.refId }).from(creditLedger).where(eq(creditLedger.idempotencyKey, input.idempotencyKey)).get();
        if (existing) {
          if (existing.userId !== input.userId || existing.type !== input.type || existing.source !== input.source || existing.amount !== input.amount || !sameOptional(existing.refType, input.refType) || !sameOptional(existing.refId, input.refId)) throw new Error("idempotency_key_conflict");
          return { id: existing.id, deduped: true, balance: readBalance(db, input.userId) };
        }
      }
      throw e;
    }
    return { id, deduped: false, balance: readBalance(db, input.userId) };
  });
}

export function addLedger(db: AppDb, input: LedgerInput): LedgerResult {
  if (LIFECYCLE_TYPES.has(input.type)) throw new Error("use_sqlite_reservation_lifecycle");
  if (input.type === "purchase_plan") throw new Error("use_atomic_wallet_plan_checkout");
  // Refunds must be tied to an original settled purchase and bounded cumulatively.
  // No such workflow is exposed yet, so the generic ledger writer must not mint them.
  if (input.type === "refund") throw new Error("use_validated_refund_workflow");
  return insertLedgerRaw(db, input);
}

export function reserveCredits(db: AppDb, userId: string, amount: number, refId: string) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("invalid_amount");
  if (!refId || !refId.trim()) throw new Error("ref_id_required");
  return asTx(db, () => {
    const idem = `reserve:${refId}`;
    const existing = db.select({ id: creditLedger.id, amount: creditLedger.amount, type: creditLedger.type, source: creditLedger.source, userId: creditLedger.userId, refType: creditLedger.refType, refId: creditLedger.refId }).from(creditLedger).where(eq(creditLedger.idempotencyKey, idem)).get();
    if (existing) {
      if (existing.userId !== userId || existing.type !== "reserve" || existing.source !== "system" || existing.amount !== amount || existing.refType !== "gpu_job" || existing.refId !== refId) throw new Error("idempotency_key_conflict");
      return { id: existing.id, deduped: true, balance: readBalance(db, userId) };
    }
    const bal = readBalance(db, userId);
    if (bal < amount) throw new Error("insufficient_credits");
    const out = insertLedgerRaw(db, { userId, type: "reserve", source: "system", amount, refType: "gpu_job", refId, idempotencyKey: idem });
    const after = readBalance(db, userId);
    if (after < 0) throw new Error("negative_balance_guard");
    return { ...out, balance: after };
  });
}

export function getInferenceJob(db: AppDb, jobId: string, userId?: string) {
  const row = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
  if (!row) return null;
  if (userId && row.userId !== userId) return null;
  return row;
}

function assertTransition(from: InferenceJobStatus, to: InferenceJobStatus) {
  if (from === to) return;
  const ok = new Map<InferenceJobStatus, Set<InferenceJobStatus>>([
    ["reserved", new Set(["queued", "failed", "canceled"])],
    ["queued", new Set(["running", "succeeded", "failed", "canceled"])],
    ["running", new Set(["succeeded", "failed", "canceled"])],
    ["succeeded", new Set()],
    ["failed", new Set()],
    ["canceled", new Set()],
  ]);
  if (!ok.get(from)?.has(to)) throw new Error(`invalid_job_transition:${from}->${to}`);
}

function sanitizeProviderBilling(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const b = value as Record<string, unknown>;
  const num = (v: unknown) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const out: Record<string, unknown> = {};
  if (typeof b.provider === "string" && b.provider) out.provider = b.provider;
  if (typeof b.source === "string" && b.source) out.source = b.source;
  out.measured = b.measured === true;
  for (const key of ["generationCostUsd", "warmupCostUsd", "totalCostUsd"] as const) {
    const n = num(b[key]);
    if (n != null) out[key] = n;
  }
  for (const key of ["runId", "warmupRunId", "instanceId", "warmupInstanceId"] as const) {
    const v = b[key];
    if (typeof v === "string" && v) out[key] = v.slice(0, 128);
  }
  return Object.keys(out).length ? out : null;
}

function extractBillingMeta(result: unknown): Record<string, unknown> | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  const providerBilling = sanitizeProviderBilling(r.providerBilling ?? r.provider_billing);
  const providerCostUsd = Number(r.providerCostUsd ?? r.costUsd);
  const axyronChargeUsd = Number(r.axyronChargeUsd);
  const out: Record<string, unknown> = {};
  if (providerBilling) {
    out.providerBilling = providerBilling;
    if (providerBilling.measured === true && typeof providerBilling.totalCostUsd === "number") {
      out.providerCostUsd = providerBilling.totalCostUsd;
    }
  }
  if (Number.isFinite(providerCostUsd) && providerCostUsd >= 0) out.providerCostUsd = providerCostUsd;
  if (Number.isFinite(axyronChargeUsd) && axyronChargeUsd >= 0) out.axyronChargeUsd = axyronChargeUsd;
  if (typeof r.provider === "string" && r.provider) out.provider = r.provider;
  if (typeof r.modelRef === "string" && r.modelRef) out.modelRef = r.modelRef;
  return Object.keys(out).length ? out : null;
}

/** Settle only after a confirmed real result. Idempotent: terminal jobs do not double-settle. */
export function settleInference(db: AppDb, userId: string, jobId: string, consumed: number, reserved: number, opts: { result?: unknown; providerStatus?: string; expectedWorkerClaim?: { workerSessionId: string; claimToken: string } } = {}) {
  if (!Number.isSafeInteger(consumed) || consumed < 0) throw new Error("consumed_must_be_non_negative_safe_integer");
  if (!Number.isSafeInteger(reserved) || reserved < 0) throw new Error("reserved_must_be_non_negative_safe_integer");
  return asTx(db, () => {
    const job = getInferenceJob(db, jobId, userId);
    if (!job) throw new Error("job_not_found");
    if (opts.expectedWorkerClaim && (job.workerSessionId !== opts.expectedWorkerClaim.workerSessionId || job.workerClaimToken !== opts.expectedWorkerClaim.claimToken)) throw new Error("worker_claim_fence_mismatch");
    const reservation = db.select().from(creditLedger).where(eq(creditLedger.idempotencyKey, `reserve:${jobId}`)).get();
    if (!reservation || reservation.userId !== userId || reservation.type !== "reserve" || reservation.source !== "system"
      || reservation.refType !== "gpu_job" || reservation.refId !== jobId
      || reservation.amount !== job.reservedCredits || reserved !== job.reservedCredits) {
      throw new Error("ledger_reservation_invariant_failed");
    }
    if (job.status === "succeeded") {
      const consumedAmount = Number(job.consumedCredits ?? 0);
      const reservedAmount = Number(job.reservedCredits ?? reserved);
      const releasedAmount = reservedAmount - consumedAmount;
      const assertEntry = (type: "consume" | "release", amount: number) => {
        if (amount === 0) return;
        const row = db.select().from(creditLedger).where(eq(creditLedger.idempotencyKey, `${type}:${jobId}`)).get();
        if (!row || row.userId !== userId || row.type !== type || row.source !== "system"
          || row.amount !== amount || row.refType !== "gpu_job" || row.refId !== jobId) {
          throw new Error("terminal_job_settlement_ledger_invariant_failed");
        }
      };
      if (!Number.isSafeInteger(consumedAmount) || consumedAmount < 0 || consumedAmount > reservedAmount
        || !Number.isSafeInteger(reservedAmount) || reservedAmount < 0) {
        throw new Error("ledger_reservation_invariant_failed");
      }
      assertEntry("consume", consumedAmount);
      assertEntry("release", releasedAmount);
      return { consumed: consumedAmount, released: releasedAmount, balance: readBalance(db, userId), deduped: true };
    }
    if (TERMINAL_JOB_STATUSES.has(job.status as InferenceJobStatus)) throw new Error(`job_terminal:${job.status}`);
    assertTransition(job.status as InferenceJobStatus, "succeeded");
    const c = Math.max(0, Math.min(Math.trunc(consumed), Math.trunc(reserved), Math.trunc(job.reservedCredits ?? reserved)));
    const release = Math.max(0, Math.trunc(job.reservedCredits ?? reserved) - c);
    const billingMeta = opts.result == null ? null : extractBillingMeta(opts.result);
    if (c > 0) insertLedgerRaw(db, { userId, type: "consume", source: "system", amount: c, refType: "gpu_job", refId: jobId, idempotencyKey: `consume:${jobId}`, meta: billingMeta ? { billing: billingMeta } : undefined });
    if (release > 0) insertLedgerRaw(db, { userId, type: "release", source: "system", amount: release, refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}`, meta: billingMeta ? { billing: billingMeta, reason: "unused_reservation" } : undefined });
    const now = new Date();
    const updated = db.update(gpuJobs).set({ consumedCredits: c, status: "succeeded", resultJson: opts.result == null ? job.resultJson : JSON.stringify(opts.result), lastProviderStatus: opts.providerStatus ?? job.lastProviderStatus, settledAt: job.settledAt ?? now, updatedAt: now, error: null }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, job.status as any))).run();
    const changes = Number((updated as any)?.changes ?? (updated as any)?.rowCount ?? 1);
    if (!changes) {
      const after = getInferenceJob(db, jobId, userId);
      if (after?.status === "succeeded") return { consumed: after.consumedCredits ?? c, released: Math.max(0, (after.reservedCredits ?? reserved) - (after.consumedCredits ?? c)), balance: readBalance(db, userId), deduped: true };
      throw new Error("job_state_conflict");
    }
    return { consumed: c, released: release, balance: readBalance(db, userId), deduped: false };
  });
}

/** Release reservation for failed/canceled jobs. Idempotent for the same terminal status; rejects nonexistent jobs. */
export function releaseInference(db: AppDb, userId: string, jobId: string, reserved: number, status: "failed" | "canceled", error?: string, expectedWorkerClaim?: { workerSessionId: string; claimToken: string }) {
  if (!Number.isSafeInteger(reserved) || reserved < 0) throw new Error("reserved_must_be_non_negative_safe_integer");
  return asTx(db, () => {
    const job = getInferenceJob(db, jobId, userId);
    if (!job) throw new Error("job_not_found");
    if (expectedWorkerClaim && (job.workerSessionId !== expectedWorkerClaim.workerSessionId || job.workerClaimToken !== expectedWorkerClaim.claimToken)) throw new Error("worker_claim_fence_mismatch");
    const reservation = db.select().from(creditLedger).where(eq(creditLedger.idempotencyKey, `reserve:${jobId}`)).get();
    if (!reservation || reservation.userId !== userId || reservation.type !== "reserve" || reservation.source !== "system"
      || reservation.refType !== "gpu_job" || reservation.refId !== jobId
      || reservation.amount !== job.reservedCredits || reserved !== job.reservedCredits) {
      throw new Error("ledger_reservation_invariant_failed");
    }
    const amt = Math.max(0, Math.trunc(job.reservedCredits ?? reserved));
    const assertReleaseLedger = () => {
      if (amt === 0) return;
      const release = db.select().from(creditLedger).where(eq(creditLedger.idempotencyKey, `release:${jobId}`)).get();
      if (!release || release.userId !== userId || release.type !== "release" || release.source !== "system"
        || release.amount !== amt || release.refType !== "gpu_job" || release.refId !== jobId) {
        throw new Error("terminal_job_release_ledger_invariant_failed");
      }
    };
    if (job.status === status) {
      assertReleaseLedger();
      return { released: amt, balance: readBalance(db, userId), deduped: true };
    }
    if (job.status === "succeeded") return { released: 0, balance: readBalance(db, userId), deduped: true, ignored: "already_succeeded" };
    if (TERMINAL_JOB_STATUSES.has(job.status as InferenceJobStatus) && job.status !== status) return { released: 0, balance: readBalance(db, userId), deduped: true, ignored: `already_${job.status}` };
    assertTransition(job.status as InferenceJobStatus, status);
    if (amt > 0) insertLedgerRaw(db, { userId, type: "release", source: "system", amount: amt, refType: "gpu_job", refId: jobId, idempotencyKey: `release:${jobId}` });
    const now = new Date();
    const updated = db.update(gpuJobs).set({ status, error: error?.slice(0, 500), updatedAt: now, consumedCredits: 0, canceledAt: status === "canceled" ? (job as any)?.canceledAt ?? now : (job as any)?.canceledAt, settledAt: (job as any)?.settledAt ?? now }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.userId, userId), eq(gpuJobs.status, job.status as any))).run();
    const changes = Number((updated as any)?.changes ?? (updated as any)?.rowCount ?? 1);
    if (!changes) {
      const after = getInferenceJob(db, jobId, userId);
      if (after?.status === status) { assertReleaseLedger(); return { released: amt, balance: readBalance(db, userId), deduped: true }; }
      if (after?.status === "succeeded") return { released: 0, balance: readBalance(db, userId), deduped: true, ignored: "already_succeeded" };
      throw new Error("job_state_conflict");
    }
    return { released: amt, balance: readBalance(db, userId), deduped: false };
  });
}

export function markInferenceJobRunning(db: AppDb, jobId: string, opts: { providerJobId?: string; providerStatus?: string } = {}) {
  return asTx(db, () => {
    const job = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    if (!job) throw new Error("job_not_found");
    if (job.status === "running") return { deduped: true };
    if (TERMINAL_JOB_STATUSES.has(job.status as InferenceJobStatus)) return { deduped: true, ignored: job.status };
    assertTransition(job.status as InferenceJobStatus, "running");
    const now = new Date();
    db.update(gpuJobs).set({ status: "running", providerJobId: opts.providerJobId ?? job.providerJobId, lastProviderStatus: opts.providerStatus ?? "running", runningAt: job.runningAt ?? now, updatedAt: now }).where(eq(gpuJobs.id, jobId)).run();
    return { deduped: false };
  });
}

export function markInferenceJobQueued(db: AppDb, jobId: string, opts: { providerJobId?: string; providerStatus?: string } = {}) {
  return asTx(db, () => {
    const job = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
    if (!job) throw new Error("job_not_found");
    if (job.status === "queued") return { deduped: true };
    if (TERMINAL_JOB_STATUSES.has(job.status as InferenceJobStatus) || job.status === "running") return { deduped: true, ignored: job.status };
    assertTransition(job.status as InferenceJobStatus, "queued");
    const now = new Date();
    db.update(gpuJobs).set({ status: "queued", providerJobId: opts.providerJobId ?? job.providerJobId, lastProviderStatus: opts.providerStatus ?? "queued", queuedAt: job.queuedAt ?? now, updatedAt: now }).where(eq(gpuJobs.id, jobId)).run();
    return { deduped: false };
  });
}

// Compatibility wrappers (prefer settleInference/releaseInference).
export const consumeReserved = (db: AppDb, userId: string, amount: number, refId: string) => settleInference(db, userId, refId, amount, amount);
export const releaseReserved = (db: AppDb, userId: string, amount: number, refId: string) => releaseInference(db, userId, refId, amount, "failed");
