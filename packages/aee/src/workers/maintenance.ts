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
  dispatchAuthorized: boolean;
}

export interface AeeWorkerMaintenanceOptions {
  /** Must consult the platform's durable governance decision for this run. */
  authorizeDispatch?: (owner: string, now: Date) => boolean | Promise<boolean>;
}

/**
 * One supervised worker-maintenance pass. Recovery always runs first.
 * Dispatch is fail-closed and requires an explicit host-supplied governance
 * authorization callback; the default is recovery-only maintenance.
 */
export class AeeWorkerMaintenance {
  constructor(
    private readonly recovery: Pick<PostgresAeeWorkerRecovery, "recoverExpired">,
    private readonly dispatcher: Pick<AeeWorkerEventDispatcher, "dispatchOnce">,
    private readonly options: AeeWorkerMaintenanceOptions = {},
  ) {}

  async runOnce(owner: string, now = new Date()): Promise<AeeWorkerMaintenanceSummary> {
    if (!owner.trim()) throw new Error("invalid_worker_maintenance_owner");
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
      throw new Error("invalid_worker_maintenance_time");
    }
    const recovery = await this.recovery.recoverExpired(now);
    const dispatchAuthorized = this.options.authorizeDispatch
      ? await this.options.authorizeDispatch(owner, now)
      : false;
    const dispatch = dispatchAuthorized
      ? await this.dispatcher.dispatchOnce(owner, now)
      : { claimed: 0, delivered: 0, retried: 0, unhandled: 0 };
    return { recovery, dispatch, dispatchAuthorized };
  }
}
