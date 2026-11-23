import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { recoverStaleInferenceJobsPg } from "@axyron/gpu-bridge";

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

export interface InferenceWorkerRecoveryRunner {
  start(): void;
  stopAndWait(): Promise<void>;
}

export function createInferenceWorkerRecoveryRunner(
  pool: Pool,
  env: Record<string, string | undefined> = process.env,
): InferenceWorkerRecoveryRunner | null {
  if (!enabled(env.AXYRON_INFERENCE_WORKER_RECOVERY_ENABLED)) return null;

  const intervalMs = Number(env.AXYRON_INFERENCE_WORKER_RECOVERY_INTERVAL_MS ?? 15_000);
  const heartbeatTimeoutMinutes = Number(env.AXYRON_INFERENCE_WORKER_HEARTBEAT_TIMEOUT_MINUTES ?? 5);
  const limit = Number(env.AXYRON_INFERENCE_WORKER_RECOVERY_LIMIT ?? 100);

  if (!Number.isSafeInteger(intervalMs) || intervalMs < 5_000 || intervalMs > 300_000) {
    throw new Error("invalid_inference_worker_recovery_interval");
  }
  if (!Number.isSafeInteger(heartbeatTimeoutMinutes) || heartbeatTimeoutMinutes < 1 || heartbeatTimeoutMinutes > 120) {
    throw new Error("invalid_inference_worker_heartbeat_timeout");
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) {
    throw new Error("invalid_inference_worker_recovery_limit");
  }

  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  const owner = env.AXYRON_INFERENCE_WORKER_RECOVERY_OWNER?.trim() || `api-inference-recovery-${randomUUID()}`;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const result = await recoverStaleInferenceJobsPg(pool, { heartbeatTimeoutMinutes, limit });
      if (result.scanned || result.requeued || result.errors.length) {
        console.info("inference_worker_recovery_tick", { owner, ...result });
      }
    } catch (error) {
      console.error("inference_worker_recovery_failed", {
        owner,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      running = false;
    }
  };

  return {
    start() {
      if (timer) return;
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref();
      void tick();
    },
    async stopAndWait() {
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      while (running) await new Promise(resolve => setTimeout(resolve, 25));
    },
  };
}
