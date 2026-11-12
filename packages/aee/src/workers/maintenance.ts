import type {
  PostgresAeeWorkerRecovery,
  PostgresAeeWorkerRecoverySummary,
} from "@axyron/db";
import type {
  AeeWorkerDispatchSummary,
  AeeWorkerEventDispatcher,
} from "./dispatcher.ts";

export interface AeeWorkerMaintenanceSummary {
  recovery: PostgresAeeWorkerRecoverySummary;
  dispatch: AeeWorkerDispatchSummary;
}

/**
 * One supervised AEE worker-maintenance pass.
 * Recovery runs before dispatch so expired receipts and outbox leases are
 * reconciled before new work is claimed. The host owns scheduling, leadership,
 * shutdown and health reporting; this class never starts a background loop.
 */
export class AeeWorkerMaintenance {
  constructor(
    private readonly recovery: Pick<PostgresAeeWorkerRecovery, "recoverExpired">,
    private readonly dispatcher: Pick<AeeWorkerEventDispatcher, "dispatchOnce">,
  ) {}

  async runOnce(owner: string, now = new Date()): Promise<AeeWorkerMaintenanceSummary> {
    if (!owner.trim()) throw new Error("invalid_worker_maintenance_owner");
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new Error("invalid_worker_maintenance_time");
    }
    const recovery = await this.recovery.recoverExpired(now);
    const dispatch = await this.dispatcher.dispatchOnce(owner, now);
    return { recovery, dispatch };
  }
}
