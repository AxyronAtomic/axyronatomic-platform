import {
  type AeeObjectiveRecord,
  type AeePlanTaskRecord,
  type AeeQueueTaskView,
  type AeeQueueWorkerView,
  type AeeTaskQueuePort,
  type AeeWorkerAssignment,
  type AeeWorkerDefinition,
  type AeeWorkerTask,
} from "@axyron/aee-contracts";
import {
  createDefaultAeeTaskHandlers,
  type AeeTaskHandler,
  type AeeTaskHandlerRegistry,
} from "./handlers.ts";
import { AeeResultVerifier } from "./verification.ts";
import { AEE_WORKERS } from "../workers/registry.ts";

export type AeeExecutionOutcome =
  | {
    kind: "completed";
    workerId: string;
    result: Record<string, unknown>;
    resultHash: string;
    checks: Record<string, boolean>;
  }
  | {
    kind: "retryable_failure" | "dead_letter";
    workerId: string | null;
    error: string;
  }
  | {
    kind: "unassigned";
    workerId: null;
    error: string;
  }
  | {
    kind: "busy";
    workerId: string | null;
    error: string;
  }
  | {
    kind: "already_completed";
    workerId: string | null;
    result: Record<string, unknown>;
    resultHash: string;
    checks: Record<string, boolean>;
  };

export interface AeeExecutionEngineOptions {
  queue: AeeTaskQueuePort;
  catalog?: readonly AeeWorkerDefinition[];
  handlers?: AeeTaskHandlerRegistry;
  verifier?: AeeResultVerifier;
  now?: () => Date;
  defaultLeaseMs?: number;
  defaultTaskTimeoutMs?: number;
  onAssigned?: (input: {
    task: AeePlanTaskRecord;
    objective: AeeObjectiveRecord;
    assignment: AeeWorkerAssignment;
    now: Date;
  }) => void | Promise<void>;
}

const RISK_RANK = { read_only: 0, proposal: 1, controlled_write: 2 } as const;

async function resolve<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

/**
 * Executes planned tasks through the existing durable worker queue. It never
 * fabricates worker capabilities and never runs a handler outside a fenced
 * lease. Handlers perform local work only; this engine grants no infra,
 * deployment, publication, GPU or model-mutation authority.
 */
export class AeeExecutionEngine {
  private readonly queue: AeeTaskQueuePort;
  private readonly catalog: readonly AeeWorkerDefinition[];
  private readonly handlers: AeeTaskHandlerRegistry;
  private readonly verifier: AeeResultVerifier;
  private readonly now: () => Date;
  private readonly defaultLeaseMs: number;
  private readonly defaultTaskTimeoutMs: number;
  private readonly onAssigned: AeeExecutionEngineOptions["onAssigned"];

  constructor(options: AeeExecutionEngineOptions) {
    this.queue = options.queue;
    this.catalog = options.catalog ?? AEE_WORKERS;
    this.handlers = options.handlers ?? createDefaultAeeTaskHandlers();
    this.verifier = options.verifier ?? new AeeResultVerifier();
    this.now = options.now ?? (() => new Date());
    this.defaultLeaseMs = options.defaultLeaseMs ?? 60_000;
    this.defaultTaskTimeoutMs = options.defaultTaskTimeoutMs ?? 10 * 60_000;
    this.onAssigned = options.onAssigned;
    if (!Number.isSafeInteger(this.defaultLeaseMs) || this.defaultLeaseMs < 1
      || !Number.isSafeInteger(this.defaultTaskTimeoutMs) || this.defaultTaskTimeoutMs < 1) {
      throw new Error("invalid_execution_engine_options");
    }
  }

  registerHandler(type: string, handler: AeeTaskHandler): void {
    if (typeof type !== "string" || !type.trim() || typeof handler !== "function") {
      throw new Error("invalid_task_handler");
    }
    this.handlers.set(type, handler);
  }

  /** Installs the approved catalogue in the durable queue without enabling it. */
  async installWorkerCatalog(now = this.now()): Promise<void> {
    const existing = await resolve(this.queue.listWorkers(500)) as AeeQueueWorkerView[];
    const known = new Set(existing.map((worker) => worker.id));
    for (const definition of this.catalog) {
      if (known.has(definition.id)) continue;
      await resolve(this.queue.registerWorker(definition, "registered", now));
    }
  }

  async execute(
    task: AeePlanTaskRecord,
    objective: AeeObjectiveRecord,
    dependencyResults: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  ): Promise<AeeExecutionOutcome> {
    const now = this.now();
    const existing = await resolve(this.queue.getTask(task.id)) as AeeQueueTaskView | null;
    if (existing?.status === "completed") {
      const result = isPlainRecord(existing.result) ? cloneRecord(existing.result) : {};
      const resultHash = typeof result.resultHash === "string"
        ? result.resultHash
        : AeeResultVerifier.hashResult(result);
      return {
        kind: "already_completed",
        workerId: existing.assignment?.workerId ?? task.workerId,
        result,
        resultHash,
        checks: {},
      };
    }
    if (existing?.status === "leased") {
      return { kind: "busy", workerId: existing.assignment?.workerId ?? null, error: "task_leased" };
    }
    if (existing?.status === "dead_letter") {
      return {
        kind: "dead_letter",
        workerId: existing.assignment?.workerId ?? null,
        error: existing.lastError ?? "task_dead_letter",
      };
    }
    if (!existing) {
      const workerTask = this.buildWorkerTask(task, objective, dependencyResults, now);
      await resolve(this.queue.enqueue(
        workerTask,
        task.verification.maxRetries + 1,
      ));
    }

    const handler = this.handlers.get(task.type);
    if (!handler) return { kind: "unassigned", workerId: null, error: "handler_not_registered" };

    const dispatched = await this.claimWithEligibleWorker(task, now);
    if (!dispatched) return { kind: "unassigned", workerId: null, error: "no_eligible_worker" };
    const { assignment } = dispatched;
    if (this.onAssigned) {
      await this.onAssigned({ task, objective, assignment, now: this.now() });
    }

    let rawResult: Readonly<Record<string, unknown>>;
    try {
      rawResult = await handler({
        objective,
        task,
        dependencyResults,
        now,
        workerId: assignment.workerId,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "task_handler_failed";
      return this.recordFailure(task.id, assignment, message);
    }

    const verification = this.verifier.verify(task, rawResult);
    if (!verification.verified) {
      return this.recordFailure(task.id, assignment, verification.reason);
    }
    const sealed = this.verifier.seal(cloneRecord(rawResult as Record<string, unknown>), verification.resultHash);
    try {
      await resolve(this.queue.complete(task.id, assignment, sealed, this.now()));
    } catch (error) {
      return {
        kind: "retryable_failure",
        workerId: assignment.workerId,
        error: error instanceof Error ? error.message : "task_completion_failed",
      };
    }
    return {
      kind: "completed",
      workerId: assignment.workerId,
      result: sealed,
      resultHash: verification.resultHash,
      checks: verification.checks,
    };
  }

  private buildWorkerTask(
    task: AeePlanTaskRecord,
    objective: AeeObjectiveRecord,
    dependencyResults: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
    now: Date,
  ): AeeWorkerTask {
    const hardDeadline = objective.deadlineAt ?? new Date(now.getTime() + this.defaultTaskTimeoutMs);
    const softDeadline = new Date(now.getTime() + this.defaultTaskTimeoutMs);
    const deadlineAt = new Date(Math.min(hardDeadline.getTime(), softDeadline.getTime()));
    if (deadlineAt.getTime() <= now.getTime()) throw new Error("objective_deadline_expired");
    return {
      id: task.id,
      type: task.type,
      requiredCapabilities: [...task.requiredCapabilities],
      risk: task.risk,
      payload: {
        ...cloneRecord(task.payload),
        objectiveId: objective.id,
        objectiveKind: objective.kind,
        objectiveTitle: objective.title,
        taskKey: task.key,
        verificationPolicy: {
          required: task.verification.required,
          independentReview: task.verification.independentReview,
          requiredResultFields: [...task.verification.requiredResultFields],
        },
        dependencyResults: Object.fromEntries(
          Object.entries(dependencyResults).map(([id, result]) => [id, cloneRecord(result)]),
        ),
      },
      createdAt: now,
      deadlineAt,
    };
  }

  private async claimWithEligibleWorker(
    task: AeePlanTaskRecord,
    now: Date,
  ): Promise<{ assignment: AeeWorkerAssignment; definition: AeeWorkerDefinition } | null> {
    const workers = await resolve(this.queue.listWorkers(500)) as AeeQueueWorkerView[];
    const leased = await resolve(this.queue.listTasks("leased", 500)) as AeeQueueTaskView[];
    const load = new Map<string, number>();
    for (const record of leased) {
      const workerId = record.assignment?.workerId;
      if (workerId) load.set(workerId, (load.get(workerId) ?? 0) + 1);
    }
    const eligible = workers
      .filter((worker) => worker.status === "enabled")
      .filter((worker) => task.preferredWorkerId === null || worker.id === task.preferredWorkerId)
      .filter((worker) => RISK_RANK[task.risk] <= RISK_RANK[worker.definition.risk])
      .filter((worker) => task.requiredCapabilities.every(
        (capability) => worker.definition.capabilities.includes(capability),
      ))
      .sort((left, right) => (load.get(left.id) ?? 0) - (load.get(right.id) ?? 0)
        || left.id.localeCompare(right.id));
    for (const worker of eligible) {
      const assignment = await resolve(this.queue.claimTask(task.id, worker.id, now, this.defaultLeaseMs)) as AeeWorkerAssignment | null;
      if (assignment) return { assignment, definition: worker.definition };
    }
    return null;
  }

  private async recordFailure(
    taskId: string,
    assignment: AeeWorkerAssignment,
    message: string,
    options?: { retryable?: boolean; notBeforeMs?: number },
  ): Promise<AeeExecutionOutcome> {
    try {
      await resolve(this.queue.fail(taskId, assignment, message, this.now(), options));
    } catch (error) {
      return {
        kind: "retryable_failure",
        workerId: assignment.workerId,
        error: error instanceof Error ? error.message : "task_failure_record_failed",
      };
    }
    const current = await resolve(this.queue.getTask(taskId)) as AeeQueueTaskView | null;
    return {
      kind: current?.status === "dead_letter" ? "dead_letter" : "retryable_failure",
      workerId: assignment.workerId,
      error: message,
    };
  }
}
