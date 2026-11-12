import type { AeeWorkerDefinition, AeeWorkerStatus } from "@axyron/aee-contracts";
import { AEE_WORKERS } from "./registry.ts";

export interface AeeWorkerCatalogStore {
  registerWorker(definition: AeeWorkerDefinition, status?: AeeWorkerStatus, now?: Date): Promise<void>;
  registerWorkers?(definitions: readonly AeeWorkerDefinition[], status?: AeeWorkerStatus, now?: Date): Promise<void>;
}

export interface AeeWorkerCatalogSyncResult {
  registered: number;
  workerIds: string[];
  status: "registered";
}

/** Idempotently synchronizes the reviewed catalogue; new workers remain registered, never enabled. */
export async function registerAeeWorkerCatalog(
  store: AeeWorkerCatalogStore,
  definitions: readonly AeeWorkerDefinition[] = AEE_WORKERS,
  now = new Date(),
): Promise<AeeWorkerCatalogSyncResult> {
  if (!(now instanceof Date) || !Number.isSafeInteger(now.getTime())) throw new Error("invalid_worker_catalog_time");
  if (definitions.length !== 30) throw new Error("invalid_worker_catalog_size");
  const ids = new Set<string>();
  for (const definition of definitions) {
    if (!definition.id.trim() || ids.has(definition.id)) throw new Error("invalid_or_duplicate_worker_id");
    ids.add(definition.id);
    const prohibited = definition.prohibited;
    if (prohibited.length !== 4 || !prohibited.includes("infra:mutate")
      || !prohibited.includes("gpu:provision") || !prohibited.includes("production:deploy")
      || !prohibited.includes("model:publish")) throw new Error("worker_prohibited_capabilities_missing");
    if (definition.capabilities.includes("aee:governance:approve")) {
      throw new Error("worker_self_approval_capability_forbidden");
    }
  }
  if (store.registerWorkers) await store.registerWorkers(definitions, "registered", now);
  else for (const definition of definitions) await store.registerWorker(definition, "registered", now);
  return { registered: definitions.length, workerIds: [...ids], status: "registered" };
}
