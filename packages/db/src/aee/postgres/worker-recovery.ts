import type { PostgresAeeOutbox } from "./outbox.ts";
import type { PostgresAeeWorkerReceipts } from "./worker-receipts.ts";

export interface PostgresAeeWorkerRecoverySummary {
  receiptsReleased: number;
  outboxRequeuedOrDeadLettered: number;
}

/**
 * Coordinates recovery of expired worker delivery state.
 * Receipt leases are released first; only then may expired outbox leases be
 * requeued. Both operations are idempotent and safe to repeat after a crash.
 * This is maintenance orchestration, not a background process: the host must
 * invoke it from its supervised maintenance loop.
 */
export class PostgresAeeWorkerRecovery {
  constructor(
    private readonly receipts: Pick<PostgresAeeWorkerReceipts, "reapExpired">,
    private readonly outbox: Pick<PostgresAeeOutbox, "reapExpired">,
  ) {}

  async recoverExpired(now = new Date()): Promise<PostgresAeeWorkerRecoverySummary> {
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new Error("invalid_worker_recovery_time");
    }
    const receiptsReleased = await this.receipts.reapExpired(now);
    const outboxRequeuedOrDeadLettered = await this.outbox.reapExpired(now);
    return { receiptsReleased, outboxRequeuedOrDeadLettered };
  }
}
