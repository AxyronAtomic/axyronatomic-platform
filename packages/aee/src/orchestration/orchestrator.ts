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
  type AeeQueueWorkerView,
  type AeeTaskQueuePort,
  type AeeWorkerMessageKind,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";
import { requiredString } from "../governance/canonical.ts";
import type { AeeObjectivePlanner } from "./planner.ts";
import { AeeRuleBasedPlanner } from "./planner.ts";
import { AeeExecutionEngine, type AeeExecutionOutcome } from "./execution-engine.ts";
import { AeeResultVerifier } from "./verification.ts";
import type { AeeTaskHandlerRegistry } from "./handlers.ts";
import { AEE_WORKERS } from "../workers/registry.ts";
import { assertAeeWorkerTeamsCanCollaborate } from "../workers/collaboration.ts";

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

export interface AeeWorkerCoordinationMessage {
  messageId: string;
  objectiveId: string;
  taskId: string | null;
  fromWorkerId: string;
  toWorkerId: string | null;
  toTeam: AeeWorkerTeam | null;
  kind: AeeWorkerMessageKind;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface AeeSupervisionSummary {
  scannedObjectives: number;
  reconciledTasks: number;
  recoveredTasks: number;
  deadLetteredTasks: number;
  staleTasks: number;
  terminalObjectives: number;
  leasesReaped: number;
}

export interface AeeOrchestrationMetrics {
  generatedAt: Date;
  objectives: number;
  openObjectives: number;
  objectivesByStatus: Record<AeeObjectiveStatus, number>;
  tasks: number;
  tasksByStatus: Record<AeePlanTaskStatus, number>;
  queue: number;
  queueByStatus: Record<"queued" | "leased" | "completed" | "dead_letter", number>;
  workers: number;
  workersByStatus: Record<string, number>;
  staleLeases: number;
  deadLetters: number;
}

export interface AeeOrchestrationHealth extends AeeOrchestrationMetrics {
  status: "ok" | "degraded";
  degradedReasons: string[];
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

function isUniqueConstraintError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const record = error as Record<string, unknown>;
  const code = typeof record.code === "string" ? record.code : "";
  return code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT";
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
      onAssigned: async ({ task, objective, assignment, now }) => {
        await this.journal(objective.id, task.id, "task.assigned", "info", "worker:" + assignment.workerId, {
          workerId: assignment.workerId,
          fencingToken: assignment.fencingToken,
          leaseExpiresAt: assignment.leaseExpiresAt.toISOString(),
        }, now);
      },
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
    try {
      await resolve(this.store.createObjectiveBundle({
        objective,
        tasks,
        events: [event],
        decisions: [decision],
      }));
    } catch (error) {
      // A concurrent submit with the same actor/idempotency key can win the
      // unique constraint between the initial lookup and bundle creation.
      // Re-read durable state so the idempotency contract remains stable across
      // SQLite/PostgreSQL instead of leaking a raw constraint error.
      if (isUniqueConstraintError(error)) {
        const raced = await resolve(this.store.findObjectiveByIdempotency(actorId, idempotencyKey));
        if (raced) {
          if (raced.title !== title || raced.description !== description
            || raced.kind !== kind || raced.priority !== priority
            || raced.maxCycles !== maxCycles) {
            throw new Error("objective_idempotency_conflict");
          }
          return this.buildSnapshot(raced.id);
        }
      }
      throw error;
    }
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
    const now = this.now();
    if (objective.deadlineAt && now.getTime() > objective.deadlineAt.getTime()) {
      const expired = await resolve(this.store.updateObjective(objective.id, objective.version, {
        status: "failed",
        updatedAt: now,
      }));
      if (!expired) throw new Error("objective_concurrency_conflict");
      await this.journal(objective.id, null, "objective_failed", "error", input.actorId, {
        reason: "objective_deadline_exceeded",
        status: "failed",
        source: "resume",
      }, now);
      return this.requireObjective(objective.id);
    }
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
    const deadlineExpired = objective.deadlineAt && now.getTime() > objective.deadlineAt.getTime();
    const effectiveStatus = deadlineExpired && (status === "planned" || status === "blocked")
      ? "failed"
      : status;
    const updated = await resolve(this.store.updateObjective(objective.id, objective.version, {
      status: effectiveStatus,
      updatedAt: now,
    }));
    if (!updated) throw new Error("objective_concurrency_conflict");
    if (cancelTasks) {
      const tasks = await resolve(this.store.listTasks(objective.id, 500));
      for (const task of tasks) {
        let currentTask: AeePlanTaskRecord | null = task;
        // Objective cancellation wins the primary CAS, but task rows have their
        // own version fences. Retry a bounded number of times after a task CAS
        // conflict so an unrelated concurrent task mutation does not leave a
        // non-terminal task permanently attached to a canceled objective.
        for (let attempt = 0; attempt < 3 && currentTask; attempt += 1) {
          if (TERMINAL_TASK.has(currentTask.status)) break;
          const canceled = await resolve(this.store.updateTask(currentTask.id, currentTask.version, {
            status: "canceled",
            error: "objective_canceled",
            updatedAt: now,
          }));
          if (canceled) break;
          currentTask = await resolve(this.store.getTask(currentTask.id));
        }
      }
    }
    await this.journal(
      objective.id,
      null,
      effectiveStatus === "failed" && deadlineExpired ? "objective_failed" : kind,
      effectiveStatus === "failed" && deadlineExpired ? "error" : "warn",
      actorId,
      deadlineExpired && effectiveStatus === "failed"
        ? { reason: "objective_deadline_exceeded", status: effectiveStatus, source: kind }
        : { reason, status: effectiveStatus },
      now,
    );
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
      .filter((objective) => objective.status === "planned"
        || objective.status === "running" || objective.status === "blocked")
      .filter((objective) => !filter || filter.has(objective.id))
      .sort((left, right) => right.priority - left.priority
        || left.createdAt.getTime() - right.createdAt.getTime());
    const results: AeeRunResult[] = [];
    for (const candidate of objectives) {
      if (results.length >= maxObjectives) break;
      // The list is only a scheduling snapshot. Re-read durable state before
      // spending a cycle so pause/cancel/terminal transitions win over stale work.
      const current = await this.requireObjective(candidate.id);
      if (TERMINAL_OBJECTIVE.has(current.status) || current.status === "paused") continue;
      if (current.status !== "planned" && current.status !== "running" && current.status !== "blocked") continue;
      results.push(await this.runObjective({
        objectiveId: current.id,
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
    if (!started) {
      const latest = await this.requireObjective(id);
      return {
        objective: latest,
        tasks: await resolve(this.store.listTasks(id, 500)),
        progressed: false,
        terminal: TERMINAL_OBJECTIVE.has(latest.status),
        blockedReason: null,
      };
    }
    objective = await this.requireObjective(id);
    await resolve(this.queue.reapExpired(now));

    const reconciled = await this.reconcileQueueTasks(id, actor, now);
    let progressed = reconciled.progressed;
    let sawUnassigned = reconciled.sawUnassigned;
    let tasks = reconciled.tasks;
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
    const terminal = await this.updateObjectiveOutcome(id, actor, sawUnassigned, now);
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

  private async reconcileQueueTasks(
    objectiveId: string,
    actor: string,
    now: Date,
  ): Promise<{
    tasks: AeePlanTaskRecord[];
    progressed: boolean;
    sawUnassigned: boolean;
    recovered: number;
    deadLettered: number;
    stale: number;
    reconciled: number;
  }> {
    let progressed = false;
    let recovered = 0;
    let deadLettered = 0;
    let stale = 0;
    let reconciled = 0;
    let tasks = await resolve(this.store.listTasks(objectiveId, 500));
    for (const task of tasks) {
      const active = task.status === "queued" || task.status === "running";
      if (!active && task.status !== "pending") continue;
      const queueTask = await resolve(this.queue.getTask(task.id)) as AeeQueueTaskView | null;
      if (!queueTask) {
        // Pending is a planning state and may legitimately have no durable
        // queue record yet. Only an active task with a missing queue record is
        // stale/recoverable here; never turn ordinary pending planning state
        // into a synthetic recovery event.
        if (!active) continue;
        const updated = await resolve(this.store.updateTask(task.id, task.version, {
          status: "pending",
          workerId: null,
          error: "queue_task_missing",
          updatedAt: now,
        }));
        if (updated) {
          stale += 1;
          progressed = true;
          await this.journal(objectiveId, task.id, "task.stale_recovered", "warn", actor, {
            previousStatus: task.status,
            error: "queue_task_missing",
          }, now);
        }
        continue;
      }
      const queueDeadline = queueTask.task.deadlineAt instanceof Date
        ? queueTask.task.deadlineAt
        : new Date(queueTask.task.deadlineAt);
      const queueDeadlineExpired = Number.isFinite(queueDeadline.getTime())
        && queueDeadline.getTime() <= now.getTime();

      // A pending orchestration task with a durable queue record is a recovery
      // case: the queue may have completed or dead-lettered while the process
      // died before acknowledging. Pending tasks without a queue record remain
      // untouched so normal planning is never mistaken for stale state.
      if (!active) {
        if (queueTask.status === "completed") {
          const applied = await this.applyCompletedQueueTask(task, queueTask, actor, now);
          if (applied) recovered += 1;
          progressed = progressed || applied;
        } else if (queueTask.status === "dead_letter") {
          const applied = await this.recoverDeadLetter(task, queueTask, actor, now);
          if (applied) deadLettered += 1;
          progressed = progressed || applied;
        } else if (queueDeadlineExpired) {
          const updated = await this.markTaskFailed(task, "task_deadline_expired", actor, now);
          if (updated) {
            deadLettered += 1;
            progressed = true;
            await this.journal(objectiveId, task.id, "task.deadline_expired", "error", actor, {
              queueStatus: queueTask.status,
              deadlineAt: queueDeadline.toISOString(),
            }, now);
          }
        }
        continue;
      }

      if (queueTask.status === "completed") {
        const applied = await this.applyCompletedQueueTask(task, queueTask, actor, now);
        if (applied) recovered += 1;
        progressed = progressed || applied;
      } else if (queueDeadlineExpired) {
        const updated = await this.markTaskFailed(task, "task_deadline_expired", actor, now);
        if (updated) {
          deadLettered += 1;
          progressed = true;
          await this.journal(objectiveId, task.id, "task.deadline_expired", "error", actor, {
            queueStatus: queueTask.status,
            deadlineAt: queueDeadline.toISOString(),
          }, now);
        }
      } else if (queueTask.status === "dead_letter") {
        const applied = await this.recoverDeadLetter(task, queueTask, actor, now);
        if (applied) deadLettered += 1;
        progressed = progressed || applied;
      } else if (queueTask.status === "queued" && task.status === "running") {
        const updated = await resolve(this.store.updateTask(task.id, task.version, {
          status: "queued",
          attempts: queueTask.attempts,
          error: queueTask.lastError,
          updatedAt: now,
        }));
        if (updated) reconciled += 1;
        progressed = progressed || updated;
      } else if (queueTask.status === "leased") {
        const updated = await resolve(this.store.updateTask(task.id, task.version, {
          status: "running",
          attempts: queueTask.attempts,
          workerId: queueTask.assignment?.workerId ?? task.workerId,
          updatedAt: now,
        }));
        if (updated) reconciled += 1;
        progressed = progressed || updated;
      }
    }
    tasks = await resolve(this.store.listTasks(objectiveId, 500));
    return {
      tasks,
      progressed,
      sawUnassigned: false,
      recovered,
      deadLettered,
      stale,
      reconciled,
    };
  }

  /**
   * Read-mostly recovery pass for external supervisors. It reaps expired
   * leases, reconciles durable queue state, propagates dependency failures and
   * repairs terminal objective outcomes without spending a new planning cycle.
   */
  async supervise(input: { actorId: string }): Promise<AeeSupervisionSummary> {
    const actorId = requiredString(input.actorId, "actor_id", 1, 200);
    const now = this.now();
    const reaped = await resolve(this.queue.reapExpired(now)) as { reaped?: number } | number | null;
    const leasesReaped = typeof reaped === "number" ? reaped : (reaped?.reaped ?? 0);
    const objectives = (await resolve(this.store.listObjectives(500)))
      .filter((objective) => !TERMINAL_OBJECTIVE.has(objective.status) && objective.status !== "paused");
    let reconciledTasks = 0;
    let recoveredTasks = 0;
    let deadLetteredTasks = 0;
    let staleTasks = 0;
    let terminalObjectives = 0;
    for (const candidate of objectives) {
      // Supervision uses a list snapshot; refresh durable state before recovery
      // so a concurrent pause/cancel cannot be processed as runnable work.
      const objective = await this.requireObjective(candidate.id);
      if (TERMINAL_OBJECTIVE.has(objective.status) || objective.status === "paused") continue;
      if (objective.deadlineAt && now.getTime() > objective.deadlineAt.getTime()) {
        const failed = await resolve(this.store.updateObjective(objective.id, objective.version, {
          status: "failed",
          updatedAt: now,
        }));
        if (failed) {
          terminalObjectives += 1;
          await this.journal(objective.id, null, "objective_failed", "error", actorId, {
            reason: "objective_deadline_exceeded",
          }, now);
        }
        continue;
      }
      const reconciliation = await this.reconcileQueueTasks(objective.id, actorId, now);
      reconciledTasks += reconciliation.reconciled + reconciliation.recovered
        + reconciliation.deadLettered + reconciliation.stale;
      recoveredTasks += reconciliation.recovered;
      deadLetteredTasks += reconciliation.deadLettered;
      staleTasks += reconciliation.stale;
      let tasks = reconciliation.tasks;
      const failed = await this.propagateDependencyFailures(tasks, actorId, now);
      if (failed) tasks = await resolve(this.store.listTasks(objective.id, 500));
      const updated = await this.updateObjectiveOutcome(
        objective.id, actorId, false, now,
      );
      if (updated && TERMINAL_OBJECTIVE.has((await this.requireObjective(objective.id)).status)) {
        terminalObjectives += 1;
      }
    }
    return {
      scannedObjectives: objectives.length,
      reconciledTasks,
      recoveredTasks,
      deadLetteredTasks,
      staleTasks,
      terminalObjectives,
      leasesReaped,
    };
  }

  /**
   * Durable worker-to-worker coordination message. Messages are stored in the
   * objective journal so they survive process restarts; delivery is at-least
   * once by idempotency key and never grants authority.
   */
  async sendWorkerMessage(input: {
    objectiveId: string;
    fromWorkerId: string;
    toWorkerId?: string | null;
    toTeam?: AeeWorkerTeam | null;
    kind?: AeeWorkerMessageKind;
    taskId?: string | null;
    idempotencyKey: string;
    payload?: Record<string, unknown>;
  }): Promise<AeeWorkerCoordinationMessage> {
    const objectiveId = requiredString(input.objectiveId, "objective_id", 1, 200);
    const fromWorkerId = requiredString(input.fromWorkerId, "from_worker_id", 1, 200);
    const idempotencyKey = requiredString(input.idempotencyKey, "idempotency_key", 8, 200);
    const kind = input.kind ?? "status";
    if (!["task", "delegation", "result", "error", "status", "review_request"].includes(kind)) {
      throw new Error("invalid_message_kind");
    }
    const toWorkerId = input.toWorkerId ? requiredString(input.toWorkerId, "to_worker_id", 1, 200) : null;
    const toTeam = input.toTeam ?? null;
    if ((toWorkerId === null) === (toTeam === null)) throw new Error("invalid_message_recipient");
    await this.requireObjective(objectiveId);
    const from = AEE_WORKERS.find((worker) => worker.id === fromWorkerId);
    if (!from) throw new Error("unknown_worker");
    let toWorker: typeof from | undefined;
    if (toWorkerId !== null) {
      toWorker = AEE_WORKERS.find((worker) => worker.id === toWorkerId);
      if (!toWorker) throw new Error("unknown_worker");
      assertAeeWorkerTeamsCanCollaborate(from.team, toWorker.team);
    } else if (toTeam !== null) {
      assertAeeWorkerTeamsCanCollaborate(from.team, toTeam);
    }
    const existing = await resolve(this.store.listEvents(objectiveId, 500));
    const duplicate = existing.find((event) => event.kind === "worker.message"
      && event.payload.idempotencyKey === idempotencyKey);
    if (duplicate) return this.messageFromEvent(duplicate);
    const payload = input.payload ?? {};
    if (!isPlainRecord(payload)) throw new Error("invalid_message_payload");
    assertSerializable(payload, "message_payload");
    const now = this.now();
    const event = this.event(objectiveId, input.taskId ?? null, "worker.message", "info", `worker:${fromWorkerId}`, {
      messageId: this.nextId(),
      fromWorkerId,
      toWorkerId,
      toTeam,
      kind,
      idempotencyKey,
      payload,
    }, now);
    await resolve(this.store.appendEvent(event));
    return this.messageFromEvent(event);
  }

  async listWorkerMessages(objectiveId: string, limit = 100): Promise<AeeWorkerCoordinationMessage[]> {
    const id = requiredString(objectiveId, "objective_id", 1, 200);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error("invalid_limit");
    await this.requireObjective(id);
    const events = await resolve(this.store.listEvents(id, 500));
    return events
      .filter((event) => event.kind === "worker.message")
      .slice(0, limit)
      .reverse()
      .map((event) => this.messageFromEvent(event));
  }

  async metrics(): Promise<AeeOrchestrationMetrics> {
    const now = this.now();
    const objectives = await resolve(this.store.listObjectives(500));
    const queue = await resolve(this.queue.listTasks(undefined, 500)) as AeeQueueTaskView[];
    const workers = await resolve(this.queue.listWorkers(500)) as AeeQueueWorkerView[];
    const objectivesByStatus: Record<AeeObjectiveStatus, number> = {
      planned: 0, running: 0, paused: 0, blocked: 0, completed: 0, failed: 0, canceled: 0,
    };
    const tasksByStatus: Record<AeePlanTaskStatus, number> = {
      pending: 0, queued: 0, running: 0, completed: 0, failed: 0, blocked: 0, canceled: 0,
    };
    let tasks = 0;
    for (const objective of objectives) {
      objectivesByStatus[objective.status] += 1;
      const entries = await resolve(this.store.listTasks(objective.id, 500));
      tasks += entries.length;
      for (const task of entries) tasksByStatus[task.status] += 1;
    }
    const queueByStatus = { queued: 0, leased: 0, completed: 0, dead_letter: 0 };
    let staleLeases = 0;
    for (const entry of queue) {
      queueByStatus[entry.status] += 1;
      if (entry.status === "leased") {
        const expires = entry.assignment?.leaseExpiresAt;
        if (expires && new Date(expires).getTime() <= now.getTime()) staleLeases += 1;
      }
    }
    const workersByStatus: Record<string, number> = {};
    for (const worker of workers) {
      workersByStatus[worker.status] = (workersByStatus[worker.status] ?? 0) + 1;
    }
    const openObjectives = objectivesByStatus.planned + objectivesByStatus.running
      + objectivesByStatus.blocked;
    return {
      generatedAt: now,
      objectives: objectives.length,
      openObjectives,
      objectivesByStatus,
      tasks,
      tasksByStatus,
      queue: queue.length,
      queueByStatus,
      workers: workers.length,
      workersByStatus,
      staleLeases,
      deadLetters: queueByStatus.dead_letter,
    };
  }

  async health(): Promise<AeeOrchestrationHealth> {
    const metrics = await this.metrics();
    const degradedReasons: string[] = [];
    if (metrics.staleLeases > 0) degradedReasons.push("stale_worker_leases");
    if (metrics.deadLetters > 0) degradedReasons.push("worker_dead_letters");
    if (metrics.objectivesByStatus.failed > 0) degradedReasons.push("failed_objectives");
    if (metrics.tasksByStatus.failed > 0) degradedReasons.push("failed_tasks");
    return {
      ...metrics,
      status: degradedReasons.length ? "degraded" : "ok",
      degradedReasons,
    };
  }

  private messageFromEvent(event: AeeObjectiveEventRecord): AeeWorkerCoordinationMessage {
    return {
      messageId: String(event.payload.messageId ?? event.id),
      objectiveId: event.objectiveId,
      taskId: event.taskId,
      fromWorkerId: String(event.payload.fromWorkerId ?? ""),
      toWorkerId: typeof event.payload.toWorkerId === "string" ? event.payload.toWorkerId : null,
      toTeam: typeof event.payload.toTeam === "string" ? event.payload.toTeam as AeeWorkerTeam : null,
      kind: event.payload.kind as AeeWorkerMessageKind,
      idempotencyKey: String(event.payload.idempotencyKey ?? ""),
      payload: isPlainRecord(event.payload.payload) ? event.payload.payload : {},
      createdAt: event.createdAt,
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
    const currentObjective = await this.requireObjective(objective.id);

    // Cancellation/terminal transitions can race with a worker that is already
    // inside its handler. Fence on both the task and objective: a cancellation
    // that won the objective CAS must prevent a stale worker outcome from
    // completing the orchestration task even if the task-level cancellation
    // update lost its own CAS race.
    if (currentObjective.deadlineAt && this.now().getTime() > currentObjective.deadlineAt.getTime()
      && !TERMINAL_OBJECTIVE.has(currentObjective.status)) {
      const expired = await resolve(this.store.updateObjective(currentObjective.id, currentObjective.version, {
        status: "failed",
        updatedAt: this.now(),
      }));
      if (expired) {
        await this.journal(currentObjective.id, null, "objective_failed", "error", actor, {
          reason: "objective_deadline_exceeded",
        }, this.now());
      }
      const latestTask = await resolve(this.store.getTask(task.id));
      if (latestTask && !TERMINAL_TASK.has(latestTask.status)) {
        const failedTask = await resolve(this.store.updateTask(task.id, latestTask.version, {
          status: "failed",
          error: "objective_deadline_exceeded",
          updatedAt: this.now(),
        }));
        if (failedTask) {
          await this.journal(currentObjective.id, task.id, "task.execution_discarded", "warn", actor, {
            executionOutcome: outcome.kind,
            reason: "objective_deadline_exceeded_before_execution_ack",
          }, this.now());
        }
      }
      return outcome;
    }

    if (currentObjective.status === "canceled" && !TERMINAL_TASK.has(current.status)) {
      const canceled = await resolve(this.store.updateTask(task.id, current.version, {
        status: "canceled",
        error: "objective_canceled",
        updatedAt: this.now(),
      }));
      if (canceled) {
        await this.journal(objective.id, task.id, "task.execution_discarded", "warn", actor, {
          executionOutcome: outcome.kind,
          reason: "objective_canceled_before_execution_ack",
        }, this.now());
      }
      return outcome;
    }

    // Cancellation/terminal transitions can race with a worker that is already
    // inside its handler. The queue lease may still finish, but the orchestration
    // record is fenced by its version/status and must never be rewritten by the
    // stale execution outcome.
    if (TERMINAL_TASK.has(current.status)) {
      if (current.status === "canceled") {
        await this.journal(objective.id, task.id, "task.execution_discarded", "warn", actor, {
          executionOutcome: outcome.kind,
          reason: "task_terminal_before_execution_ack",
        }, this.now());
      }
      return outcome;
    }

    if (outcome.kind === "completed" || outcome.kind === "already_completed") {
      const completed = await resolve(this.store.updateTask(task.id, current.version, {
        status: "completed",
        attempts: current.attempts + 1,
        workerId: outcome.workerId,
        result: outcome.result,
        resultHash: outcome.resultHash,
        error: null,
        updatedAt: this.now(),
      }));
      if (completed) {
        await this.journal(objective.id, task.id, "task.completed", "info", actor, {
          workerId: outcome.workerId,
          resultHash: outcome.resultHash,
        }, this.now());
      }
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
      // Queue dead-letter is terminal for this execution attempt. Mirror the
      // durable attempt consumed by the queue and do not run a second CAS
      // update against the stale task version.
      const updated = await resolve(this.store.updateTask(task.id, current.version, {
        status: "failed",
        attempts: current.attempts + 1,
        workerId: outcome.workerId,
        error: outcome.error,
        updatedAt: this.now(),
      }));
      if (updated) await this.journal(objective.id, task.id, "task.failed", "error", actor, {
        error: outcome.error,
      }, this.now());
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

  private async recoverDeadLetter(
    task: AeePlanTaskRecord,
    queueTask: AeeQueueTaskView,
    actor: string,
    now: Date,
  ): Promise<boolean> {
    // Dead-letter is a terminal queue decision. Automatic supervision must not
    // reset the durable attempt counter and silently turn it into unlimited
    // retries. Administrative requeue remains an explicit queue operation.
    // Mirror the attempt consumed by the queue so orchestration accounting does
    // not report a dead-letter task with zero attempts.
    const error = queueTask.lastError ?? task.error ?? "task_dead_letter";
    const updated = await resolve(this.store.updateTask(task.id, task.version, {
      status: "failed",
      attempts: queueTask.attempts,
      error,
      updatedAt: now,
    }));
    if (updated) {
      await this.journal(task.objectiveId, task.id, "task.failed", "error", actor, { error }, now);
    }
    return updated;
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
    actor: string,
    sawUnassigned: boolean,
    now: Date,
  ): Promise<boolean> {
    const objective = await this.requireObjective(objectiveId);
    if (TERMINAL_OBJECTIVE.has(objective.status)) return true;
    // Do not derive a terminal objective transition from the caller's task
    // snapshot: another coordinator may have advanced a task after that
    // snapshot was captured. Re-read the durable task set before computing
    // progress and keep the objective CAS as the final fence.
    const durableTasks = await resolve(this.store.listTasks(objectiveId, 500));
    // A pause is an explicit operator interruption. A stale tick may finish
    // an already-running handler after the pause wins; it must not promote
    // the paused objective back to completed/failed/blocked.
    if (objective.status === "paused") return false;
    let status: AeeObjectiveStatus = objective.status;
    let decisionKind: string | null = null;
    let reason = "";
    const durableProgress = computeObjectiveProgress(durableTasks);
    if (durableProgress.total > 0 && durableProgress.completed === durableProgress.total) {
      status = "completed";
      decisionKind = "objective_completed";
      reason = "all planned tasks completed and verified";
    } else if (durableProgress.failed + durableProgress.blocked > 0
      && durableProgress.pending + durableProgress.queued + durableProgress.running === 0) {
      status = "failed";
      decisionKind = "objective_failed";
      reason = "one or more tasks failed or were blocked";
    } else if (sawUnassigned && durableProgress.running === 0) {
      status = "blocked";
      decisionKind = "objective_blocked";
      reason = "no eligible enabled worker could claim ready tasks";
    } else if (durableProgress.pending === 0 && durableProgress.queued === 0 && durableProgress.running === 0) {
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
        progress: durableProgress,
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
    const event = this.event(objectiveId, taskId, kind, severity, actor, payload, now);
    const decision = this.decision(objectiveId, taskId, kind, actor,
      typeof payload.reason === "string" ? payload.reason : kind, payload, now);
    await resolve(this.store.appendJournal(event, decision));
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
