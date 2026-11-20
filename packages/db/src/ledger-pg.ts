/**
 * Compatibility surface for the historical PostgreSQL ledger module.
 *
 * The authoritative implementation is ./postgres-ledger.ts. It is what the
 * runtime selector uses, so tests and production share one set of guarantees:
 * per-user row locking, guarded reservation lifecycle, idempotency and
 * non-negative balance invariants. Do not reintroduce a second implementation.
 */
export type {
  PgLedgerType as LedgerType,
  PgLedgerSource as LedgerSource,
  PgLedgerInput as LedgerInput,
  PgLedgerResult as LedgerResult,
} from "./postgres-ledger.ts";

export type InferenceJobStatus = "reserved" | "queued" | "running" | "succeeded" | "failed" | "canceled";

export {
  getPostgresBalance as getBalancePg,
  addPostgresLedger as addLedgerPg,
  reservePostgresCredits as reserveCreditsPg,
  settlePostgresInference as settleInferencePg,
  releasePostgresInference as releaseInferencePg,
} from "./postgres-ledger.ts";
