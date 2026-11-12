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
 * is called. The host owns scheduling, process leadership and health reporting.
 */
export class AeeWorkerMaintenanceRunner {
  private cancelSchedule: (() => void) | undefined;
  private activeTick: Promise<void> | undefined;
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
    try {
      this.cancelSchedule = this.options.scheduler.schedule(() => {
        void this.tick();
      }, this.options.intervalMs);
    } catch (error) {
      this.stopped = true;
      this.cancelSchedule = undefined;
      throw error;
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelSchedule?.();
    this.cancelSchedule = undefined;
  }

  /**
   * Stops future ticks and waits for an in-flight pass to settle. It does not
   * cancel a database transaction or handler already executing.
   */
  async stopAndWait(): Promise<void> {
    this.stop();
    await this.activeTick;
  }

  /** Exposed for supervised hosts and deterministic tests; overlapping ticks are ignored. */
  tick(): Promise<void> {
    if (this.stopped || this.running) return Promise.resolve();
    this.running = true;
    const pass = this.executeTick();
    const tracked = pass.finally(() => {
      this.running = false;
      if (this.activeTick === tracked) this.activeTick = undefined;
    });
    this.activeTick = tracked;
    return tracked;
  }

  private async executeTick(): Promise<void> {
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
    }
  }
}
