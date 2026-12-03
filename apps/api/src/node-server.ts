import { serve } from "@hono/node-server";
import { checkObjectStorageReadiness } from "./lib/object-storage.ts";
import { app } from "./app.ts";
import { initState, closeState } from "./lib/state.ts";
import { createApiAeeWorkerMaintenanceRunner, syncApiAeeWorkerCatalog } from "./lib/aee-worker-maintenance.ts";
import { createInferenceWorkerRecoveryRunner } from "./lib/inference-worker-recovery.ts";
import { createSupportNotificationOutboxRunner } from "./lib/support-notification-outbox.ts";
import { createAnnualCreditGrantRunner } from "./lib/annual-credit-grants.ts";
import { createQvaPayReconciliationRunner } from "./lib/qvapay-reconciliation.ts";
import {
  assertProductionEmailConfiguration,
  assertProductionOAuthConfiguration,
  assertProductionObjectStorageConfiguration,
  assertProductionPersistenceConfiguration,
  assertProductionPersistenceRuntime,
  assertProductionSecrets,
  assertProductionSecurityConfiguration,
  assertProductionBillingConfiguration,
  assertProductionInferenceConfiguration,
} from "./lib/production-config.ts";

const port = Number(process.env.PORT || 8787);

async function main() {
  // Fail closed before database initialization: do not create local SQLite
  // files or start serving when production secrets/persistence are unsafe.
  assertProductionPersistenceConfiguration(process.env);
  assertProductionSecurityConfiguration(process.env);
  assertProductionEmailConfiguration(process.env);
  assertProductionOAuthConfiguration(process.env);
  assertProductionBillingConfiguration(process.env);
  assertProductionInferenceConfiguration(process.env);
  assertProductionObjectStorageConfiguration(process.env);
  const objectStorageReadiness = await checkObjectStorageReadiness(process.env);
  if (!objectStorageReadiness.ok) {
    throw new Error(`production_object_storage_unavailable:${objectStorageReadiness.reason}`);
  }
  await assertProductionSecrets(process.env);
  const runtime = await initState();
  assertProductionPersistenceRuntime(process.env, runtime);
  if (runtime.mode === "postgres" && runtime.pg
    && /^(1|true|yes)$/i.test(process.env.AEE_WORKER_CATALOG_SYNC_ENABLED ?? "")) {
    const registered = await syncApiAeeWorkerCatalog(runtime.pg);
    console.info("aee_worker_catalog_sync_complete", { registered, executionEnabled: false });
  }
  const workerMaintenance = runtime.mode === "postgres" && runtime.pg
    ? createApiAeeWorkerMaintenanceRunner(runtime.pg)
    : null;
  const inferenceWorkerRecovery = runtime.mode === "postgres" && runtime.pg
    ? createInferenceWorkerRecoveryRunner(runtime.pg)
    : null;
  const supportNotificationOutbox = runtime.mode === "postgres" && runtime.pg
    ? createSupportNotificationOutboxRunner(runtime.pg)
    : null;
  const annualCreditGrantRunner = runtime.mode === "postgres" && runtime.pg
    ? createAnnualCreditGrantRunner(runtime.pg)
    : null;
  const qvaPayReconciliationRunner = runtime.mode === "postgres" && runtime.pg
    ? createQvaPayReconciliationRunner(runtime.pg)
    : null;
  const server = serve({ fetch: app.fetch, port });
  workerMaintenance?.start();
  inferenceWorkerRecovery?.start();
  supportNotificationOutbox?.start();
  annualCreditGrantRunner?.start();
  qvaPayReconciliationRunner?.start();
  console.log(`AXYRON ATOMIC API listening on http://localhost:${port}`);

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`api_shutdown_started signal=${signal}`);
    void (async () => {
      // Stop scheduling first and let the active pass settle before closing
      // the PostgreSQL pool it uses.
      await qvaPayReconciliationRunner?.stopAndWait();
      await annualCreditGrantRunner?.stopAndWait();
      await supportNotificationOutbox?.stopAndWait();
      await inferenceWorkerRecovery?.stopAndWait();
      await workerMaintenance?.stopAndWait();
      await new Promise<void>((resolve, reject) => {
        server.close((error?: Error) => error ? reject(error) : resolve());
      });
      await closeState();
    })().then(() => {
      console.log("api_shutdown_complete");
      process.exit(0);
    }).catch((error) => {
      console.error("api_shutdown_failed", error);
      process.exit(1);
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
}

main().catch((e) => {
  console.error("api_start_failed", e);
  void closeState().finally(() => process.exit(1));
});
