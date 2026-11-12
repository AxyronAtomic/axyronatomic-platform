import {
  AeeWorkerMaintenance,
  type AeeWorkerMaintenanceSummary,
} from "./maintenance.ts";

export interface AeeWorkerMaintenanceScheduler {
  schedule(callback: () => void, intervalMs: number): () => void;
}

export interface AeeWorkerMaintenanceRunnerOptions {
  owner: string;
  intervalMs: number;
  maintenance: Pick<AeeWorkerMaintenance, "runOnce">;
  scheduler: AeeWorkerMaintenanceScheduler;
  now?: () => Date;
  onResult?: (result: AeeWorkerMaintenanceSummary) => void;
  onError?: (error: unknown) => void;
}

/**
 * Opt-in host-controlled maintenance loop. No timer is created until start()
 * is called, and the scheduler is injected so lifecycle and timing are owned
 * by the application host and deterministic in tests.
 */
export class AeeWorkerMaintenanceRunner {
  private cancelSchedule: (() => void) | undefined;
  private running = false;
  private stopped = true;

  constructor(private readonly options: AeeWorkerMaintenanceRunnerOptions) {
    if (!options.owner.trim()) throw new Error("invalid_worker_maintenance_owner");
    if (!Number.isSafeInteger(options.intervalMs) || options.intervalMs < 1_000) {
      throw new Error("invalid_worker_maintenance_interval");
    }
  }

  get isRunning(): boolean {
    return this.running;
  }

  get isStarted(): boolean {
    return !this.stopped;
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.cancelSchedule = this.options.scheduler.schedule(() => {
      void this.tick();
    }, this.options.intervalMs);
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelSchedule?.();
    this.cancelSchedule = undefined;
  }

  /** Exposed for supervised hosts and deterministic tests; overlapping ticks are ignored. */
  async tick(): Promise<void> {
    if (this.stopped || this.running) return;
    this.running = true;
    try {
      const now = this.options.now?.() ?? new Date();
      const result = await this.options.maintenance.runOnce(this.options.owner, now);
      this.options.onResult?.(result);
    } catch (error) {
      try {
        this.options.onError?.(error);
      } catch {
        // Observability callbacks must not destabilize the maintenance loop.
      }
    } finally {
      this.running = false;
    }
  }
}
