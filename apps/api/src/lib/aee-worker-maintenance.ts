import { randomUUID } from "node:crypto";
import {
  AeeWorkerEventDispatcher,
  AeeWorkerMaintenance,
  AeeWorkerMaintenanceRunner,
  registerAeeWorkerCatalog,
} from "@axyron/aee";
import {
  createPostgresAeeOutbox,
  createPostgresAeeWorkerDeliveryCoordinator,
  createPostgresAeeWorkerMemory,
  createPostgresAeeWorkerReceipts,
  createPostgresAeeWorkerQueue,
  PostgresAeeWorkerRecovery,
} from "@axyron/db";

type PgPool = Parameters<typeof createPostgresAeeOutbox>[0];

/** Persist all reviewed worker definitions as registered without enabling execution. */
export async function syncApiAeeWorkerCatalog(pool: PgPool): Promise<number> {
  const queue = createPostgresAeeWorkerQueue(pool);
  const result = await registerAeeWorkerCatalog(queue);
  return result.registered;
}

function enabled(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? "");
}

/**
 * Creates the API-hosted worker maintenance runner only when explicitly
 * enabled and backed by the authoritative PostgreSQL runtime.
 *
 * Dispatch intentionally remains fail-closed: this host has no registered
 * worker handlers or durable governance authorization provider yet. The
 * runner can recover expired delivery state but cannot claim/execute events.
 */
export function createApiAeeWorkerMaintenanceRunner(
  pool: PgPool,
  env: Record<string, string | undefined> = process.env,
): AeeWorkerMaintenanceRunner | null {
  if (!enabled(env.AEE_WORKER_MAINTENANCE_ENABLED)) return null;

  const intervalMs = Number(env.AEE_WORKER_MAINTENANCE_INTERVAL_MS ?? 5_000);
  if (!Number.isSafeInteger(intervalMs) || intervalMs < 1_000 || intervalMs > 300_000) {
    throw new Error("invalid_aee_worker_maintenance_interval");
  }

  const outbox = createPostgresAeeOutbox(pool);
  const receipts = createPostgresAeeWorkerReceipts(pool);
  const memory = createPostgresAeeWorkerMemory(pool);
  const delivery = createPostgresAeeWorkerDeliveryCoordinator(pool);
  const recovery = new PostgresAeeWorkerRecovery(receipts, outbox);
  const dispatcher = new AeeWorkerEventDispatcher(
    outbox,
    { leaseMs: intervalMs * 2, batchSize: 20 },
    memory,
    receipts,
    delivery,
  );
  const maintenance = new AeeWorkerMaintenance(recovery, dispatcher);

  return new AeeWorkerMaintenanceRunner({
    owner: env.AEE_WORKER_MAINTENANCE_OWNER?.trim() || `api-maintenance-${randomUUID()}`,
    intervalMs,
    maintenance,
    scheduler: {
      schedule(callback, delay) {
        const timer = setInterval(callback, delay);
        timer.unref();
        return () => clearInterval(timer);
      },
    },
    onResult(result) {
      console.info("aee_worker_maintenance_tick", {
        recovery: result.recovery,
        dispatchAuthorized: result.dispatchAuthorized,
      });
    },
    onError(error) {
      console.error("aee_worker_maintenance_failed", error);
    },
  });
}
