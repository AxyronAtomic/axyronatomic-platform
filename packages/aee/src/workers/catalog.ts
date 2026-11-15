import type { AeeWorkerDefinition, AeeWorkerStatus } from "@axyron/aee-contracts";
import { AEE_WORKERS } from "./registry.ts";
import { ownPropertyDescriptors } from "./own-descriptors.ts";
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
        && Object.getPrototypeOf(supplied) !== null)
      || Object.getOwnPropertySymbols(supplied).length) {
      throw new Error("invalid_worker_definition");
    }
    const descriptors = ownPropertyDescriptors(supplied);
    const expectedKeys = ["id", "name", "team", "specialty", "capabilities", "risk", "prohibited"];
    if (Object.keys(descriptors).length !== expectedKeys.length
      || Object.keys(descriptors).some((key) => !expectedKeys.includes(key))) {
      throw new Error("invalid_worker_definition");
    }
    const read = (key: string): unknown => {
      const descriptor = descriptors[key];
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
        throw new Error("invalid_worker_definition");
      }
      return descriptor.value;
    };
    const id = read("id");
    const name = read("name");
    const team = read("team");
    const specialty = read("specialty");
    const risk = read("risk");
    const capabilities = read("capabilities");
    const prohibited = read("prohibited");
    const copyStrings = (value: unknown, code: string, max: number): string[] => {
      if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
        || Object.getOwnPropertySymbols(value).length) throw new Error(code);
      const arrayDescriptors = ownPropertyDescriptors(value);
      const length = (arrayDescriptors.length as PropertyDescriptor | undefined)?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > max
        || Object.keys(arrayDescriptors).length !== length + 1) throw new Error(code);
      const result: string[] = [];
      for (let index = 0; index < length; index += 1) {
        const descriptor = arrayDescriptors[String(index)];
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)
          || typeof descriptor.value !== "string" || !descriptor.value.trim()) {
          throw new Error(code);
        }
        result.push(descriptor.value);
      }
      return result;
    };
    if (typeof id !== "string" || !id.trim() || id.length > 120 || ids.has(id)) {
      throw new Error("invalid_or_duplicate_worker_id");
    }
    if (typeof name !== "string" || !name.trim() || name.length > 160
      || typeof specialty !== "string" || !specialty.trim() || specialty.length > 500) {
      throw new Error("invalid_worker_identity");
    }
    if (typeof team !== "string" || !isWorkerTeam(team)) throw new Error("invalid_worker_team");
    if (typeof risk !== "string" || !isWorkerRisk(risk)) throw new Error("invalid_worker_risk");
    const safeCapabilities = copyStrings(capabilities, "invalid_worker_capabilities", 128);
    if (safeCapabilities.length === 0 || safeCapabilities.some((value) => !isWorkerCapability(value))
      || new Set(safeCapabilities).size !== safeCapabilities.length || !safeCapabilities.includes("aee:read")) {
      throw new Error("invalid_worker_capabilities");
    }
    if (safeCapabilities.includes("aee:governance:approve")) {
      throw new Error("worker_self_approval_capability_forbidden");
    }
    const safeProhibited = copyStrings(prohibited, "worker_prohibited_capabilities_missing", 16);
    if (safeProhibited.length !== REQUIRED_PROHIBITIONS.length
      || REQUIRED_PROHIBITIONS.some((value, index) => safeProhibited[index] !== value)) {
      throw new Error("worker_prohibited_capabilities_missing");
    }
    ids.add(id);
    snapshots.push(Object.freeze({
      id, name, team, specialty,
      capabilities: Object.freeze(safeCapabilities),
      risk,
      prohibited: Object.freeze(safeProhibited),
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
