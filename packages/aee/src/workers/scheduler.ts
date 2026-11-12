import {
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
export class AeeWorkerScheduler {
  constructor(
    private readonly queue: SqliteAeeWorkerQueue,
    private readonly definitions: readonly AeeWorkerDefinition[] = AEE_WORKERS,
  ) {}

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
