/**
 * Composite persistence boundary for one governed AEE cycle operation.
 *
 * This is a contract only. It does not claim that the current SQLite or
 * PostgreSQL adapters implement a shared transaction. A production adapter
 * must prove that every repository below uses the same physical transaction.
 */
import type { AeeUnitOfWork, AeeUnitOfWorkOptions } from "./unit-of-work.ts";
import type {
  CycleRecord,
  CycleTransitionRecord,
  GovernanceTransaction,
} from "./governance.ts";

export type AeeOperationStatus = "committed" | "rejected";

export interface AeeOperationReceiptRecord {
  /** Stable operation identifier, unique within the actor/cycle scope. */
  id: string;
  cycleId: string;
  actorId: string;
  action: string;
  stepKey: string;
  idempotencyKey: string;
  /** Hash of the complete canonical request, including authorization scope. */
  requestHash: string;
  /** Hash of the immutable authorization request/scope binding; never store a raw nonce or token. */
  authorizationBindingHash: string | null;
  status: AeeOperationStatus;
  cycleVersion: number;
  transitionId: string | null;
  result: Record<string, unknown> | null;
  createdAt: Date;
}

export interface AeeOutboxRecord {
  id: string;
  aggregateType: "aee_cycle";
  aggregateId: string;
  aggregateVersion: number;
  eventType: string;
  /** Canonical, non-secret event payload. */
  payload: Record<string, unknown>;
  payloadHash: string;
  createdAt: Date;
  publishedAt: Date | null;
  attempts: number;
}

export interface AeeOperationRepository {
  findReceipt(input: {
    actorId: string;
    cycleId: string;
    idempotencyKey: string;
  }): Promise<AeeOperationReceiptRecord | null>;
  insertReceipt(record: AeeOperationReceiptRecord): Promise<void>;
  appendOutbox(record: AeeOutboxRecord): Promise<void>;
}

export interface CompositeAeeTransaction extends AeeUnitOfWork, GovernanceTransaction {
  readonly operations: AeeOperationRepository;
}

export interface CompositeAeeTransactionOptions extends AeeUnitOfWorkOptions {
  /** Request serializable isolation where the adapter supports it. */
  isolation?: "default" | "serializable";
}

export interface CompositeAeeTransactionResult<T> {
  value: T;
  /** Returned only after the adapter has committed the shared transaction. */
  committed: true;
}

export interface CompositeAeeTransactionFactory {
  /**
   * Governance, cycle, AEE repositories, operation receipt and outbox MUST
   * share one database transaction/connection. Resolve commits; throw rolls
   * back every write. No network, GPU, model execution or other external
   * side effect may run inside this callback.
   */
  withTransaction<T>(
    work: (tx: CompositeAeeTransaction) => Promise<T>,
    options?: CompositeAeeTransactionOptions,
  ): Promise<CompositeAeeTransactionResult<T>>;
}

/** Detached cycle snapshot used to bind a receipt to the committed transition. */
export interface CompositeCycleCommit {
  cycle: CycleRecord;
  transition: CycleTransitionRecord;
  receipt: AeeOperationReceiptRecord;
}

export type AeeOperationReplayIdentity = Pick<
  AeeOperationReceiptRecord,
  "actorId" | "cycleId" | "action" | "stepKey" | "idempotencyKey" | "requestHash" | "authorizationBindingHash"
>;

export class AeeOperationReplayConflict extends Error {
  readonly code = "aee_operation_replay_conflict";

  constructor() {
    super("aee_operation_replay_conflict");
    this.name = "AeeOperationReplayConflict";
  }
}

/**
 * A receipt may satisfy a retry only when every immutable operation binding
 * matches. A matching idempotency key alone is never sufficient.
 */
export function assertAeeOperationReplayCompatible(
  existing: AeeOperationReceiptRecord,
  requested: AeeOperationReplayIdentity,
): AeeOperationReceiptRecord {
  const fields: (keyof AeeOperationReplayIdentity)[] = [
    "actorId",
    "cycleId",
    "action",
    "stepKey",
    "idempotencyKey",
    "requestHash",
    "authorizationBindingHash",
  ];
  for (const field of fields) {
    if (existing[field] !== requested[field]) {
      throw new AeeOperationReplayConflict();
    }
  }
  return existing;
}
