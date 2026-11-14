import type { AeeWorkerDefinition, AeeWorkerStatus } from "@axyron/aee-contracts";
import { AEE_WORKERS } from "./registry.ts";
import {
  REQUIRED_PROHIBITIONS,
  isWorkerCapability,
  isWorkerRisk,
  isWorkerTeam,
} from "./worker-definition.ts";

export interface AeeWorkerCatalogStore {
  registerWorker(definition: AeeWorkerDefinition, status?: AeeWorkerStatus, now?: Date): Promise<void>;
  registerWorkers?(definitions: readonly AeeWorkerDefinition[], status?: AeeWorkerStatus, now?: Date): Promise<void>;
}

export interface AeeWorkerCatalogSyncResult {
  registered: number;
  workerIds: string[];
  status: "registered";
}

/**
 * Validates and snapshots the complete catalogue before the first persistence
 * call. Invalid catalogues therefore cannot leave a partially registered set.
 * Registration never enables execution or grants governance approval.
 */
export async function registerAeeWorkerCatalog(
  store: AeeWorkerCatalogStore,
  definitions: readonly AeeWorkerDefinition[] = AEE_WORKERS,
  now = new Date(),
): Promise<AeeWorkerCatalogSyncResult> {
  if (!store || typeof store.registerWorker !== "function") {
    throw new Error("worker_catalog_store_unavailable");
  }
  if (!(now instanceof Date) || !Number.isSafeInteger(now.getTime())) {
    throw new Error("invalid_worker_catalog_time");
  }
  if (!Array.isArray(definitions) || definitions.length !== 30) {
    throw new Error("invalid_worker_catalog_size");
  }

  const ids = new Set<string>();
  const snapshots: AeeWorkerDefinition[] = [];

  for (const supplied of definitions) {
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)
      || (Object.getPrototypeOf(supplied) !== Object.prototype
        && Object.getPrototypeOf(supplied) !== null)) {
      throw new Error("invalid_worker_definition");
    }

    const definition = supplied as AeeWorkerDefinition;
    if (typeof definition.id !== "string" || !definition.id.trim()
      || definition.id.length > 120 || ids.has(definition.id)) {
      throw new Error("invalid_or_duplicate_worker_id");
    }
    if (typeof definition.name !== "string" || !definition.name.trim()
      || definition.name.length > 160
      || typeof definition.specialty !== "string" || !definition.specialty.trim()
      || definition.specialty.length > 500) {
      throw new Error("invalid_worker_identity");
    }
    if (typeof definition.team !== "string" || !isWorkerTeam(definition.team)) {
      throw new Error("invalid_worker_team");
    }
    if (typeof definition.risk !== "string" || !isWorkerRisk(definition.risk)) {
      throw new Error("invalid_worker_risk");
    }

    if (!Array.isArray(definition.capabilities) || definition.capabilities.length === 0
      || definition.capabilities.some((value) => typeof value !== "string" || !isWorkerCapability(value))
      || new Set(definition.capabilities).size !== definition.capabilities.length
      || !definition.capabilities.includes("aee:read")) {
      throw new Error("invalid_worker_capabilities");
    }
    if (definition.capabilities.includes("aee:governance:approve")) {
      throw new Error("worker_self_approval_capability_forbidden");
    }

    if (!Array.isArray(definition.prohibited)
      || definition.prohibited.length !== REQUIRED_PROHIBITIONS.length
      || REQUIRED_PROHIBITIONS.some((value, index) => definition.prohibited[index] !== value)) {
      throw new Error("worker_prohibited_capabilities_missing");
    }

    ids.add(definition.id);
    snapshots.push(Object.freeze({
      id: definition.id,
      name: definition.name,
      team: definition.team,
      specialty: definition.specialty,
      capabilities: Object.freeze([...definition.capabilities]),
      risk: definition.risk,
      prohibited: Object.freeze([...definition.prohibited]),
    }) as AeeWorkerDefinition);
  }

  const immutableSnapshots = Object.freeze(snapshots);
  if (store.registerWorkers) {
    await store.registerWorkers(immutableSnapshots, "registered", now);
  } else {
    for (const definition of immutableSnapshots) {
      await store.registerWorker(definition, "registered", now);
    }
  }

  return { registered: immutableSnapshots.length, workerIds: [...ids], status: "registered" };
}
