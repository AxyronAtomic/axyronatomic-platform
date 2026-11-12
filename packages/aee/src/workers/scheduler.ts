import {
  AEE_WORKER_CAPABILITIES,
  AEE_WORKER_TEAMS,
  type AeeWorkerAssignment,
  type AeeWorkerDefinition,
  type AeeWorkerStatus,
  type AeeWorkerTask,
} from "@axyron/aee-contracts";
import {
  type DurableWorkerTaskRecord,
  type DurableWorkerTaskStatus,
  type SqliteAeeWorkerQueue,
} from "@axyron/db";
import { AEE_WORKERS } from "./registry.ts";

/**
 * Durable scheduler facade over the SQLite queue. It only manages task state
 * and leases: no task handler, model, filesystem, network, deployment, GPU or
 * publication action is executed by this component.
 */
function snapshotCatalog(definitions: readonly AeeWorkerDefinition[]): readonly AeeWorkerDefinition[] {
  if (!Array.isArray(definitions) || Object.getPrototypeOf(definitions) !== Array.prototype) {
    throw new Error("invalid_worker_catalog");
  }
  const snapshots: AeeWorkerDefinition[] = [];
  const ids = new Set<string>();
  for (const supplied of definitions) {
    if (!supplied || typeof supplied !== "object" || Array.isArray(supplied)
      || (Object.getPrototypeOf(supplied) !== Object.prototype && Object.getPrototypeOf(supplied) !== null)
      || Object.getOwnPropertySymbols(supplied).length) {
      throw new Error("invalid_worker_catalog");
    }
    const descriptors = Object.getOwnPropertyDescriptors(supplied);
    const keys = ["id", "name", "team", "specialty", "capabilities", "risk", "prohibited"];
    if (Object.keys(descriptors).length !== keys.length
      || Object.keys(descriptors).some((key) => !keys.includes(key))
      || keys.some((key) => !descriptors[key]?.enumerable || !("value" in descriptors[key]!))) {
      throw new Error("invalid_worker_catalog");
    }
    const read = (key: string): unknown => descriptors[key]!.value;
    const id = read("id");
    const name = read("name");
    const team = read("team");
    const specialty = read("specialty");
    const risk = read("risk");
    const capabilities = read("capabilities");
    const prohibited = read("prohibited");
    const copyList = (value: unknown): string[] => {
      if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
        || Object.getOwnPropertySymbols(value).length) throw new Error("invalid_worker_catalog");
      const items: string[] = [];
      const listDescriptors = Object.getOwnPropertyDescriptors(value);
      const length = listDescriptors.length?.value;
      if (!Number.isSafeInteger(length) || length < 0 || Object.keys(listDescriptors).length !== length + 1) {
        throw new Error("invalid_worker_catalog");
      }
      for (let index = 0; index < length; index += 1) {
        const descriptor = listDescriptors[String(index) as keyof typeof listDescriptors];
        if (!descriptor?.enumerable || !("value" in descriptor)
          || typeof descriptor.value !== "string" || !descriptor.value.trim()) {
          throw new Error("invalid_worker_catalog");
        }
        items.push(descriptor.value);
      }
      if (new Set(items).size !== items.length) throw new Error("invalid_worker_catalog");
      return items;
    };
    if (typeof id !== "string" || !id.trim() || ids.has(id)) {
      throw new Error("invalid_or_duplicate_worker_id");
    }
    if (typeof name !== "string" || !name.trim()
      || typeof specialty !== "string" || !specialty.trim()
      || typeof team !== "string" || !AEE_WORKER_TEAMS.includes(team as typeof AEE_WORKER_TEAMS[number])
      || (risk !== "read_only" && risk !== "proposal" && risk !== "controlled_write")) {
      throw new Error("invalid_worker_catalog");
    }
    const capabilityList = copyList(capabilities);
    const prohibitedList = copyList(prohibited);
    if (capabilityList.length === 0
      || capabilityList.some((capability) => !AEE_WORKER_CAPABILITIES.includes(
        capability as typeof AEE_WORKER_CAPABILITIES[number],
      ))
      || prohibitedList.join("\\0") !== [
        "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
      ].join("\\0")) {
      throw new Error("invalid_worker_catalog");
    }
    ids.add(id);
    snapshots.push({
      id,
      name,
      team: team as AeeWorkerDefinition["team"],
      specialty,
      capabilities: capabilityList as AeeWorkerDefinition["capabilities"],
      risk: risk as AeeWorkerDefinition["risk"],
      prohibited: prohibitedList as AeeWorkerDefinition["prohibited"],
    });
  }
  return snapshots;
}

export class AeeWorkerScheduler {
  private readonly definitions: readonly AeeWorkerDefinition[];

  constructor(
    private readonly queue: SqliteAeeWorkerQueue,
    definitions: readonly AeeWorkerDefinition[] = AEE_WORKERS,
  ) {
    this.definitions = snapshotCatalog(definitions);
  }

  installCatalog(now = new Date()): void {
    for (const definition of this.definitions) {
      this.queue.registerWorker(definition, "registered", now);
    }
  }

  setWorkerStatus(workerId: string, status: AeeWorkerStatus, now = new Date()): void {
    if (!this.definitions.some((worker) => worker.id === workerId)) {
      throw new Error("worker_not_in_catalog");
    }
    this.queue.setWorkerStatus(workerId, status, now);
  }

  enableWorker(workerId: string, now = new Date()): void {
    this.setWorkerStatus(workerId, "enabled", now);
  }

  suspendWorker(workerId: string, now = new Date()): void {
    this.setWorkerStatus(workerId, "suspended", now);
  }

  submit(task: AeeWorkerTask, maxAttempts = 3): DurableWorkerTaskRecord {
    return this.queue.enqueue(task, maxAttempts);
  }

  claimNext(workerId: string, now = new Date(), leaseMs = 30_000): AeeWorkerAssignment | null {
    return this.queue.claim(workerId, now, leaseMs);
  }

  complete(
    taskId: string,
    assignment: AeeWorkerAssignment,
    result: Readonly<Record<string, unknown>>,
    now = new Date(),
  ): void {
    this.queue.complete(taskId, assignment, result, now);
  }

  fail(taskId: string, assignment: AeeWorkerAssignment, error: string, now = new Date()): void {
    this.queue.fail(taskId, assignment, error, now);
  }

  recoverExpiredLeases(now = new Date()): number {
    return this.queue.reapExpired(now);
  }

  getTask(taskId: string): DurableWorkerTaskRecord | null {
    return this.queue.getTask(taskId);
  }

  listTasks(status?: DurableWorkerTaskStatus, limit = 100): DurableWorkerTaskRecord[] {
    return this.queue.listTasks(status, limit);
  }
}
