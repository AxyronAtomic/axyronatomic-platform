import { randomUUID } from "node:crypto";
import {
  assertAeeTaskGraph,
  computeObjectiveProgress,
  type AeeObjectiveDecisionRecord,
  type AeeObjectiveEventRecord,
  type AeeObjectivePriority,
  type AeeObjectiveRecord,
  type AeeObjectiveSnapshot,
  type AeeObjectiveStatus,
  type AeeOrchestrationStore,
  type AeePlanTaskRecord,
  type AeePlanTaskStatus,
  type AeeQueueTaskView,
  type AeeTaskQueuePort,
} from "@axyron/aee-contracts";
import { requiredString } from "../governance/canonical.ts";
import type { AeeObjectivePlanner } from "./planner.ts";
import { AeeRuleBasedPlanner } from "./planner.ts";
import { AeeExecutionEngine, type AeeExecutionOutcome } from "./execution-engine.ts";
import { AeeResultVerifier } from "./verification.ts";
import type { AeeTaskHandlerRegistry } from "./handlers.ts";
import { AEE_WORKERS } from "../workers/registry.ts";

const TERMINAL_OBJECTIVE: ReadonlySet<AeeObjectiveStatus> = new Set([
  "completed", "failed", "canceled",
]);
const TERMINAL_TASK: ReadonlySet<AeePlanTaskStatus> = new Set([
  "completed", "failed", "blocked", "canceled",
]);

export interface AeeSubmitObjectiveInput {
  actorId: string;
  title: string;
  description: string;
  kind?: string;
  priority?: AeeObjectivePriority;
  maxCycles?: number;
  deadlineAt?: Date | null;
  metadata?: Record<string, unknown>;
  idempotencyKey: string;
  correlationId?: string;
}

export interface AeeOrchestratorOptions {
  store: AeeOrchestrationStore;
  queue: AeeTaskQueuePort;
  planner?: AeeObjectivePlanner;
  engine?: AeeExecutionEngine;
  handlers?: AeeTaskHandlerRegistry;
  verifier?: AeeResultVerifier;
  now?: () => Date;
  nextId?: () => string;
  maxParallel?: number;
  defaultMaxCycles?: number;
}

export interface AeeTickResult {
  objective: AeeObjectiveRecord;
  tasks: AeePlanTaskRecord[];
  progressed: boolean;
  terminal: boolean;
  blockedReason: string | null;
}

export interface AeeRunResult {
  objective: AeeObjectiveRecord;
  cyclesRun: number;
  snapshot: AeeObjectiveSnapshot;
  stoppedBy: "terminal" | "max_cycles" | "no_progress" | "paused";
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function assertSerializable(value: unknown, label: string): void {
  try {
    const encoded = JSON.stringify(value);
    if (encoded === undefined || Buffer.byteLength(encoded, "utf8") > 256 * 1024) {
      throw new Error("invalid");
    }
  } catch {
    throw new Error(`${label}_invalid`);
  }
}

async function resolve<T>(value: T | Promise<T>): Promise<T> {
  return await value;
}

/**
 * Central AEE orchestrator: objective intake, decomposition, dependency
 * scheduling, governed worker assignment, bounded parallel execution,
 * verification, retries, interruption and durable decision/event journaling.
 *
 * It composes the existing planner/queue/runtime boundaries. It does not
 * enable workers, grant permissions or perform prohibited operations.
 */
export class AeeOrchestrator {
  private readonly store: AeeOrchestrationStore;
  private readonly queue: AeeTaskQueuePort;
  private readonly planner: AeeObjectivePlanner;
  private readonly engine: AeeExecutionEngine;
  private readonly verifier: AeeResultVerifier;
  private readonly now: () => Date;
  private readonly nextId: () => string;
  private readonly maxParallel: number;
  private readonly defaultMaxCycles: number;

  constructor(options: AeeOrchestratorOptions) {
    this.store = options.store;
    this.queue = options.queue;
    this.planner = options.planner ?? new AeeRuleBasedPlanner();
    this.verifier = options.verifier ?? new AeeResultVerifier();
    this.now = options.now ?? (() => new Date());
    this.nextId = options.nextId ?? (() => randomUUID());
    this.maxParallel = options.maxParallel ?? 4;
    this.defaultMaxCycles = options.defaultMaxCycles ?? 8;
    if (!Number.isSafeInteger(this.maxParallel) || this.maxParallel < 1 || this.maxParallel > 30) {
      throw new Error("invalid_max_parallel");
    }
    this.engine = options.engine ?? new AeeExecutionEngine({
      queue: this.queue,
      catalog: AEE_WORKERS,
      ...(options.handlers ? { handlers: options.handlers } : {}),
      verifier: this.verifier,
      now: this.now,
    });
  }

  get executionEngine(): AeeExecutionEngine {
    return this.engine;
  }

  async installWorkerCatalog(): Promise<void> {
    await this.engine.installWorkerCatalog(this.now());
  }

  async submitObjective(input: AeeSubmitObjectiveInput): Promise<AeeObjectiveSnapshot> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const title = requiredString(input.title, "title", 3, 200);
    const description = requiredString(input.description, "description", 3, 8_000);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    const kind = input.kind ? requiredString(input.kind, "kind", 1, 80) : "generic";
    const priority = input.priority ?? 50;
    if (!Number.isSafeInteger(priority) || priority < 0 || priority > 100) {
      throw new Error("invalid_priority");
    }
    const maxCycles = input.maxCycles ?? this.defaultMaxCycles;
    if (!Number.isSafeInteger(maxCycles) || maxCycles < 1 || maxCycles > 1_000) {
      throw new Error("invalid_max_cycles");
    }
    const now = this.now();
    const deadlineAt = input.deadlineAt ?? null;
    if (deadlineAt !== null && (!(deadlineAt instanceof Date) || !Number.isFinite(deadlineAt.getTime())
      || deadlineAt.getTime() <= now.getTime())) {
      throw new Error("invalid_deadline");
    }
    const metadata = input.metadata ?? {};
    if (!isPlainRecord(metadata)) throw new Error("invalid_metadata");
    assertSerializable(metadata, "metadata");
    const correlationId = input.correlationId
      ? requiredString(input.correlationId, "correlation_id", 8, 200)
      : this.nextId();

    const existing = await resolve(this.store.findObjectiveByIdempotency(actorId, idempotencyKey));
    if (existing) {
      if (existing.title !== title || existing.description !== description
        || existing.kind !== kind || existing.priority !== priority
        || existing.maxCycles !== maxCycles) {
        throw new Error("objective_idempotency_conflict");
      }
      return this.buildSnapshot(existing.id);
    }

    const objective: AeeObjectiveRecord = {
      id: this.nextId(),
      correlationId,
      idempotencyKey,
      actorId,
      title,
      description,
      kind,
      priority,
      status: "planned",
      maxCycles,
      cyclesExecuted: 0,
      deadlineAt,
      metadata: JSON.parse(JSON.stringify(metadata)) as Record<string, unknown>,
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    const planned = this.planner.plan(objective);
    assertAeeTaskGraph(planned);
    const tasks: AeePlanTaskRecord[] = planned.map((task) => ({
      ...task,
      status: "pending",
      attempts: 0,
      workerId: null,
      result: null,
      resultHash: null,
      error: null,
      queueTaskId: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
    }));
    const event = this.event(objective.id, null, "objective.submitted", "info", actorId, {
      taskCount: tasks.length,
      kind,
      priority,
    }, now);
    const decision = this.decision(objective.id, null, "objective_planned", actorId,
      "objective decomposed into a validated task DAG", {
        taskCount: tasks.length,
        taskIds: tasks.map((task) => task.id),
      }, now);
    await resolve(this.store.createObjectiveBundle({
      objective,
      tasks,
      events: [event],
      decisions: [decision],
    }));
    return this.buildSnapshot(objective.id);
  }

  async getSnapshot(objectiveId: string): Promise<AeeObjectiveSnapshot> {
    const id = requiredString(objectiveId, "objective_id", 1, 200);
    return this.buildSnapshot(id);
  }

  async listObjectives(limit = 50): Promise<AeeObjectiveRecord[]> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
    return await resolve(this.store.listObjectives(limit));
  }

  async pause(input: { objectiveId: string; actorId: string; reason: string }): Promise<AeeObjectiveRecord> {
    return this.setInterruption(input, "paused", "objective_paused");
  }

  async resume(input: { objectiveId: string; actorId: string; reason: string }): Promise<AeeObjectiveRecord> {
    const objective = await this.requireObjective(input.objectiveId);
    if (objective.status !== "paused") throw new Error("objective_not_paused");
    return this.setInterruption(input, objective.cyclesExecuted >= objective.maxCycles ? "blocked" : "planned", "objective_resumed");
  }

  async cancel(input: { objectiveId: string; actorId: string; reason: string }): Promise<AeeObjectiveRecord> {
    return this.setInterruption(input, "canceled", "objective_canceled", true);
  }

  private async setInterruption(
    input: { objectiveId: string; actorId: string; reason: string },
    status: AeeObjectiveStatus,
    kind: string,
    cancelTasks = false,
  ): Promise<AeeObjectiveRecord> {
    const objectiveId = requiredString(input.objectiveId, "objective_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const reason = requiredString(input.reason, "reason", 3, 500);
    const objective = await this.requireObjective(objectiveId);
    if (TERMINAL_OBJECTIVE.has(objective.status)) throw new Error("objective_terminal");
    const now = this.now();
    const updated = await resolve(this.store.updateObjective(objective.id, objective.version, {
      status,
      updatedAt: now,
    }));
    if (!updated) throw new Error("objective_concurrency_conflict");
    if (cancelTasks) {
      const tasks = await resolve(this.store.listTasks(objective.id, 500));
      for (const task of tasks) {
        if (TERMINAL_TASK.has(task.status)) continue;
        await resolve(this.store.updateTask(task.id, task.version, {
          status: "canceled",
          error: "objective_canceled",
          updatedAt: now,
        }));
      }
    }
    await this.journal(objective.id, null, kind, "warn", actorId, { reason, status }, now);
    return (await this.requireObjective(objective.id));
  }

  /** Runs bounded autonomous cycles for a single objective. */
  async runObjective(input: {
    objectiveId: string;
    actorId: string;
    maxCycles?: number;
  }): Promise<AeeRunResult> {
    const objectiveId = requiredString(input.objectiveId, "objective_id", 1, 200);
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const maxCycles = input.maxCycles ?? this.defaultMaxCycles;
    if (!Number.isSafeInteger(maxCycles) || maxCycles < 1 || maxCycles > 1_000) {
      throw new Error("invalid_max_cycles");
    }
    let cyclesRun = 0;
    let stoppedBy: AeeRunResult["stoppedBy"] = "max_cycles";
    for (let cycle = 0; cycle < maxCycles; cycle += 1) {
      const current = await this.requireObjective(objectiveId);
      if (current.status === "paused") { stoppedBy = "paused"; break; }
      if (TERMINAL_OBJECTIVE.has(current.status)) { stoppedBy = "terminal"; break; }
      const tick = await this.tick(objectiveId, actorId);
      cyclesRun += 1;
      if (tick.terminal) { stoppedBy = "terminal"; break; }
      if (!tick.progressed) { stoppedBy = "no_progress"; break; }
    }
    return {
      objective: await this.requireObjective(objectiveId),
      cyclesRun,
      snapshot: await this.buildSnapshot(objectiveId),
      stoppedBy,
    };
  }

  /**
   * Autonomous scheduling pass across all runnable objectives. Ordering is by
   * priority desc, then age. Every objective receives at most maxCyclesPerObjective.
   */
  async runAutonomousCycles(input: {
    actorId: string;
    objectiveIds?: readonly string[];
    maxObjectives?: number;
    maxCyclesPerObjective?: number;
  }): Promise<AeeRunResult[]> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const maxObjectives = input.maxObjectives ?? 20;
    const maxCyclesPerObjective = input.maxCyclesPerObjective ?? 3;
    if (!Number.isSafeInteger(maxObjectives) || maxObjectives < 1 || maxObjectives > 200
      || !Number.isSafeInteger(maxCyclesPerObjective) || maxCyclesPerObjective < 1 || maxCyclesPerObjective > 100) {
      throw new Error("invalid_autonomous_cycle_budget");
    }
    const filter = input.objectiveIds ? new Set(input.objectiveIds) : null;
    const objectives = (await resolve(this.store.listObjectives(500)))
      .filter((objective) => objective.status === "planned" || objective.status === "running")
      .filter((objective) => !filter || filter.has(objective.id))
      .sort((left, right) => right.priority - left.priority
        || left.createdAt.getTime() - right.createdAt.getTime())
      .slice(0, maxObjectives);
    const results: AeeRunResult[] = [];
    for (const objective of objectives) {
      results.push(await this.runObjective({
        objectiveId: objective.id,
        actorId,
        maxCycles: maxCyclesPerObjective,
      }));
    }
    return results;
  }

  /** One coordination wave: reconcile, unblock, dispatch and verify. */
  async tick(objectiveId: string, actorId: string): Promise<AeeTickResult> {
    const id = requiredString(objectiveId, "objective_id", 1, 200);
    const actor = requiredString(actorId, "actor_id", 1, 200);
    let objective = await this.requireObjective(id);
    if (TERMINAL_OBJECTIVE.has(objective.status) || objective.status === "paused") {
      return {
        objective,
        tasks: await resolve(this.store.listTasks(id, 500)),
        progressed: false,
        terminal: TERMINAL_OBJECTIVE.has(objective.status),
        blockedReason: null,
      };
    }
    const now = this.now();
    if (objective.deadlineAt && now.getTime() > objective.deadlineAt.getTime()) {
      return this.failObjective(objective, actor, "objective_deadline_exceeded", now);
    }
    if (objective.cyclesExecuted >= objective.maxCycles) {
      return this.failObjective(objective, actor, "cycle_budget_exhausted", now);
    }

    const started = await resolve(this.store.updateObjective(objective.id, objective.version, {
      status: "running",
      cyclesExecuted: objective.cyclesExecuted + 1,
      updatedAt: now,
    }));
    if (!started) throw new Error("objective_concurrency_conflict");
    objective = await this.requireObjective(id);
    await resolve(this.queue.reapExpired(now));

    let progressed = false;
    let sawUnassigned = false;
    let tasks = await resolve(this.store.listTasks(id, 500));

    // Reconcile queue-backed task state before scheduling the next wave.
    for (const task of tasks) {
      if (task.status !== "queued" && task.status !== "running") continue;
      const queueTask = await resolve(this.queue.getTask(task.id)) as AeeQueueTaskView | null;
      if (!queueTask) continue;
      if (queueTask.status === "completed") {
        const applied = await this.applyCompletedQueueTask(task, queueTask, actor, now);
        progressed = progressed || applied;
      } else if (queueTask.status === "dead_letter") {
        const applied = await this.recoverDeadLetter(task, actor, now);
        progressed = progressed || applied;
      } else if (queueTask.status === "queued" && task.status === "running") {
        const updated = await resolve(this.store.updateTask(task.id, task.version, {
          status: "queued",
          attempts: queueTask.attempts,
          error: queueTask.lastError,
          updatedAt: now,
        }));
        progressed = progressed || updated;
      } else if (queueTask.status === "leased") {
        const updated = await resolve(this.store.updateTask(task.id, task.version, {
          status: "running",
          attempts: queueTask.attempts,
          workerId: queueTask.assignment?.workerId ?? task.workerId,
          updatedAt: now,
        }));
        progressed = progressed || updated;
      }
    }

    tasks = await resolve(this.store.listTasks(id, 500));
    progressed = await this.propagateDependencyFailures(tasks, actor, now) || progressed;
    tasks = await resolve(this.store.listTasks(id, 500));

    const ready = tasks
      .filter((task) => task.status === "pending")
      .filter((task) => task.dependsOn.every((dependency) => tasks.find((entry) => entry.id === dependency)?.status === "completed"))
      .sort((left, right) => right.priority - left.priority
        || left.createdAt.getTime() - right.createdAt.getTime()
        || left.id.localeCompare(right.id));

    const safeParallel = ready.filter((task) => task.risk !== "controlled_write");
    const serial = ready.filter((task) => task.risk === "controlled_write");

    const runOne = async (task: AeePlanTaskRecord): Promise<void> => {
      const outcome = await this.dispatchTask(task, objective, tasks, actor, now);
      if (outcome.kind === "completed" || outcome.kind === "already_completed"
        || outcome.kind === "retryable_failure" || outcome.kind === "dead_letter") {
        progressed = true;
      }
      if (outcome.kind === "unassigned") sawUnassigned = true;
    };

    const reset = await this.runWithConcurrency(safeParallel, this.maxParallel, runOne);
    for (const task of serial) await reset(task);

    tasks = await resolve(this.store.listTasks(id, 500));
    const progress = computeObjectiveProgress(tasks);
    const terminal = await this.updateObjectiveOutcome(id, tasks, progress, actor, sawUnassigned, now);
    objective = await this.requireObjective(id);
    const blockedReason = objective.status === "blocked" || objective.status === "failed"
      ? tasks.find((task) => task.status === "failed" || task.status === "blocked")?.error ?? null
      : null;
    return {
      objective,
      tasks,
      progressed,
      terminal: TERMINAL_OBJECTIVE.has(objective.status),
      blockedReason,
    };
  }

  private async dispatchTask(
    task: AeePlanTaskRecord,
    objective: AeeObjectiveRecord,
    tasks: readonly AeePlanTaskRecord[],
    actor: string,
    now: Date,
  ): Promise<AeeExecutionOutcome> {
    const dependencyResults: Record<string, Readonly<Record<string, unknown>>> = {};
    for (const dependency of task.dependsOn) {
      const upstream = tasks.find((entry) => entry.id === dependency);
      if (upstream?.result) dependencyResults[dependency] = upstream.result;
    }
    const started = await resolve(this.store.updateTask(task.id, task.version, {
      status: "running",
      workerId: null,
      queueTaskId: task.id,
      error: null,
      updatedAt: now,
    }));
    if (!started) return { kind: "busy", workerId: null, error: "task_concurrency_conflict" };

    const outcome = await this.engine.execute(task, objective, dependencyResults);
    const current = await resolve(this.store.getTask(task.id));
    if (!current) return outcome;

    if (outcome.kind === "completed" || outcome.kind === "already_completed") {
      await resolve(this.store.updateTask(task.id, current.version, {
        status: "completed",
        attempts: current.attempts + 1,
        workerId: outcome.workerId,
        result: outcome.result,
        resultHash: outcome.resultHash,
        error: null,
        updatedAt: this.now(),
      }));
      await this.journal(objective.id, task.id, "task.completed", "info", actor, {
        workerId: outcome.workerId,
        resultHash: outcome.resultHash,
      }, this.now());
      return outcome;
    }

    if (outcome.kind === "unassigned") {
      await resolve(this.store.updateTask(task.id, current.version, {
        status: "pending",
        workerId: null,
        error: outcome.error,
        updatedAt: this.now(),
      }));
      await this.journal(objective.id, task.id, "task.unassigned", "warn", actor, {
        error: outcome.error,
      }, this.now());
      return outcome;
    }

    if (outcome.kind === "busy") {
      await resolve(this.store.updateTask(task.id, current.version, {
        status: "running",
        error: outcome.error,
        updatedAt: this.now(),
      }));
      return outcome;
    }

    const queueTask = await resolve(this.queue.getTask(task.id)) as AeeQueueTaskView | null;
    if (outcome.kind === "dead_letter") {
      const recovered = await this.recoverDeadLetter(current, actor, this.now()) && false;
      if (!recovered) {
        const updated = await resolve(this.store.updateTask(task.id, current.version, {
          status: "failed",
          attempts: current.attempts + 1,
          error: outcome.error,
          updatedAt: this.now(),
        }));
        if (updated) await this.journal(objective.id, task.id, "task.failed", "error", actor, {
          error: outcome.error,
        }, this.now());
      }
      return outcome;
    }

    await resolve(this.store.updateTask(task.id, current.version, {
      status: queueTask?.status === "queued" ? "pending" : "running",
      attempts: current.attempts + 1,
      workerId: outcome.workerId,
      error: outcome.error,
      updatedAt: this.now(),
    }));
    await this.journal(objective.id, task.id, "task.retry_scheduled", "warn", actor, {
      error: outcome.error,
      queueStatus: queueTask?.status ?? null,
    }, this.now());
    return outcome;
  }

  private async applyCompletedQueueTask(
    task: AeePlanTaskRecord,
    queueTask: AeeQueueTaskView,
    actor: string,
    now: Date,
  ): Promise<boolean> {
    const stored = isPlainRecord(queueTask.result) ? queueTask.result : null;
    if (!stored) {
      return await this.markTaskFailed(task, "queue_result_missing", actor, now);
    }
    const { resultHash: storedHash, ...envelope } = stored;
    const verification = this.verifier.verify(task, envelope);
    if (!verification.verified || (typeof storedHash === "string" && storedHash !== verification.resultHash)) {
      return await this.markTaskFailed(task, verification.reason, actor, now);
    }
    const updated = await resolve(this.store.updateTask(task.id, task.version, {
      status: "completed",
      workerId: queueTask.assignment?.workerId ?? task.workerId,
      result: stored,
      resultHash: verification.resultHash,
      error: null,
      updatedAt: now,
    }));
    if (updated) {
      await this.journal(task.objectiveId, task.id, "task.completed", "info", actor, {
        recoveredFromQueue: true,
        resultHash: verification.resultHash,
      }, now);
    }
    return updated;
  }

  private async recoverDeadLetter(task: AeePlanTaskRecord, actor: string, now: Date): Promise<boolean> {
    const maxAttempts = task.verification.maxRetries + 1;
    if (task.attempts < maxAttempts) {
      const requeued = await resolve(this.queue.requeue(task.id, now)) as boolean;
      if (requeued) {
        await resolve(this.store.updateTask(task.id, task.version, {
          status: "pending",
          error: task.error ?? "dead_letter_recovery",
          updatedAt: now,
        }));
        await this.journal(task.objectiveId, task.id, "task.recovery_scheduled", "warn", actor, {
          attempts: task.attempts,
          maxAttempts,
        }, now);
        return true;
      }
    }
    return this.markTaskFailed(task, task.error ?? "task_dead_letter", actor, now);
  }

  private async markTaskFailed(
    task: AeePlanTaskRecord,
    error: string,
    actor: string,
    now: Date,
  ): Promise<boolean> {
    const updated = await resolve(this.store.updateTask(task.id, task.version, {
      status: "failed",
      error,
      updatedAt: now,
    }));
    if (updated) {
      await this.journal(task.objectiveId, task.id, "task.failed", "error", actor, { error }, now);
    }
    return updated;
  }

  private async propagateDependencyFailures(
    tasks: readonly AeePlanTaskRecord[],
    actor: string,
    now: Date,
  ): Promise<boolean> {
    let changedAny = false;
    let changed = true;
    const current = new Map(tasks.map((task) => [task.id, task]));
    while (changed) {
      changed = false;
      for (const task of current.values()) {
        if (task.status !== "pending" && task.status !== "queued") continue;
        const failedDependency = task.dependsOn.find((dependency) => {
          const state = current.get(dependency)?.status;
          return state === "failed" || state === "blocked" || state === "canceled";
        });
        if (!failedDependency) continue;
        const updated = await resolve(this.store.updateTask(task.id, task.version, {
          status: "blocked",
          error: `dependency_not_satisfied:${failedDependency}`,
          updatedAt: now,
        }));
        if (updated) {
          const next = await resolve(this.store.getTask(task.id));
          if (next) current.set(task.id, next);
          changed = true;
          changedAny = true;
          await this.journal(task.objectiveId, task.id, "task.blocked", "warn", actor, {
            dependency: failedDependency,
          }, now);
        }
      }
    }
    return changedAny;
  }

  private async updateObjectiveOutcome(
    objectiveId: string,
    tasks: readonly AeePlanTaskRecord[],
    progress: ReturnType<typeof computeObjectiveProgress>,
    actor: string,
    sawUnassigned: boolean,
    now: Date,
  ): Promise<boolean> {
    const objective = await this.requireObjective(objectiveId);
    if (TERMINAL_OBJECTIVE.has(objective.status)) return true;
    let status: AeeObjectiveStatus = objective.status;
    let decisionKind: string | null = null;
    let reason = "";
    if (progress.total > 0 && progress.completed === progress.total) {
      status = "completed";
      decisionKind = "objective_completed";
      reason = "all planned tasks completed and verified";
    } else if (progress.failed + progress.blocked > 0
      && progress.pending + progress.queued + progress.running === 0) {
      status = "failed";
      decisionKind = "objective_failed";
      reason = "one or more tasks failed or were blocked";
    } else if (sawUnassigned && progress.running === 0) {
      status = "blocked";
      decisionKind = "objective_blocked";
      reason = "no eligible enabled worker could claim ready tasks";
    } else if (progress.pending === 0 && progress.queued === 0 && progress.running === 0) {
      status = "blocked";
      decisionKind = "objective_blocked";
      reason = "no runnable task remains";
    }
    if (status === objective.status && decisionKind === null) return false;
    const updated = await resolve(this.store.updateObjective(objective.id, objective.version, {
      status,
      updatedAt: now,
    }));
    if (!updated) return false;
    if (decisionKind) {
      await this.journal(objective.id, null, decisionKind, status === "completed" ? "info" : "error", actor, {
        reason,
        progress,
      }, now);
    }
    return true;
  }

  private async failObjective(
    objective: AeeObjectiveRecord,
    actor: string,
    reason: string,
    now: Date,
  ): Promise<AeeTickResult> {
    const updated = await resolve(this.store.updateObjective(objective.id, objective.version, {
      status: "failed",
      updatedAt: now,
    }));
    if (updated) {
      await this.journal(objective.id, null, "objective_failed", "error", actor, { reason }, now);
    }
    const tasks = await resolve(this.store.listTasks(objective.id, 500));
    return {
      objective: await this.requireObjective(objective.id),
      tasks,
      progressed: updated,
      terminal: true,
      blockedReason: reason,
    };
  }

  private async buildSnapshot(objectiveId: string): Promise<AeeObjectiveSnapshot> {
    const objective = await this.requireObjective(objectiveId);
    const [tasks, events, decisions] = await Promise.all([
      resolve(this.store.listTasks(objective.id, 500)),
      resolve(this.store.listEvents(objective.id, 200)),
      resolve(this.store.listDecisions(objective.id, 200)),
    ]);
    return {
      objective,
      tasks,
      progress: computeObjectiveProgress(tasks),
      events,
      decisions,
    };
  }

  private async requireObjective(objectiveId: string): Promise<AeeObjectiveRecord> {
    const objective = await resolve(this.store.getObjective(objectiveId));
    if (!objective) throw new Error("objective_not_found");
    return objective;
  }

  private async runWithConcurrency<T>(
    items: readonly T[],
    limit: number,
    worker: (item: T) => Promise<void>,
  ): Promise<(item: T) => Promise<void>> {
    let index = 0;
    const run = async (): Promise<void> => {
      while (index < items.length) {
        const current = items[index];
        index += 1;
        if (current === undefined) continue;
        await worker(current);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
    // Serial controlled-write tasks are executed by the caller one at a time.
    return worker;
  }

  private async journal(
    objectiveId: string,
    taskId: string | null,
    kind: string,
    severity: "info" | "warn" | "error",
    actor: string,
    payload: Record<string, unknown>,
    now: Date,
  ): Promise<void> {
    await resolve(this.store.appendEvent(this.event(objectiveId, taskId, kind, severity, actor, payload, now)));
    await resolve(this.store.appendDecision(this.decision(objectiveId, taskId, kind, actor,
      typeof payload.reason === "string" ? payload.reason : kind, payload, now)));
  }

  private event(
    objectiveId: string,
    taskId: string | null,
    kind: string,
    severity: "info" | "warn" | "error",
    actor: string,
    payload: Record<string, unknown>,
    now: Date,
  ): AeeObjectiveEventRecord {
    return {
      id: this.nextId(),
      objectiveId,
      taskId,
      kind,
      severity,
      actor,
      payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
      createdAt: now,
    };
  }

  private decision(
    objectiveId: string,
    taskId: string | null,
    kind: string,
    actor: string,
    reason: string,
    payload: Record<string, unknown>,
    now: Date,
  ): AeeObjectiveDecisionRecord {
    return {
      id: this.nextId(),
      objectiveId,
      taskId,
      kind,
      actor,
      reason,
      payload: JSON.parse(JSON.stringify(payload)) as Record<string, unknown>,
      createdAt: now,
    };
  }
}
