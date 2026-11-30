/**
 * Contracts for the AEE central orchestration engine: objectives, versioned
 * plans, task dependency graphs, execution records and durable journals.
 *
 * These contracts describe local governed coordination. They do not grant
 * infrastructure, GPU, deployment, publication or model-mutation authority.
 */
import type {
  AeeWorkerCapability,
  AeeWorkerRisk,
  AeeWorkerTask,
} from "./workers.ts";

export type AeeObjectiveStatus =
  | "planned"
  | "running"
  | "paused"
  | "blocked"
  | "completed"
  | "failed"
  | "canceled";

export type AeePlanTaskStatus =
  | "pending"
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "blocked"
  | "canceled";

export type AeeObjectivePriority = number;

export interface AeeTaskVerificationPolicy {
  /** Result must satisfy the envelope contract before it is accepted. */
  required: boolean;
  /** A second, independent review task must validate the result. */
  independentReview: boolean;
  /** Result fields that must be present (in addition to `ok`). */
  requiredResultFields: readonly string[];
  /** Additional execution attempts allowed after a failure. */
  maxRetries: number;
}

export interface AeeObjectiveRecord {
  id: string;
  correlationId: string;
  idempotencyKey: string;
  actorId: string;
  title: string;
  description: string;
  kind: string;
  priority: AeeObjectivePriority;
  status: AeeObjectiveStatus;
  maxCycles: number;
  cyclesExecuted: number;
  deadlineAt: Date | null;
  metadata: Record<string, unknown>;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AeePlannedTask {
  id: string;
  objectiveId: string;
  key: string;
  type: string;
  title: string;
  requiredCapabilities: readonly AeeWorkerCapability[];
  risk: AeeWorkerRisk;
  priority: number;
  /** Plan task IDs this task depends on. */
  dependsOn: readonly string[];
  payload: Record<string, unknown>;
  verification: AeeTaskVerificationPolicy;
  preferredWorkerId: string | null;
}

export interface AeePlanTaskRecord extends AeePlannedTask {
  status: AeePlanTaskStatus;
  attempts: number;
  workerId: string | null;
  result: Record<string, unknown> | null;
  resultHash: string | null;
  error: string | null;
  queueTaskId: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AeeObjectiveEventRecord {
  id: string;
  objectiveId: string;
  taskId: string | null;
  kind: string;
  severity: "info" | "warn" | "error";
  actor: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface AeeObjectiveDecisionRecord {
  id: string;
  objectiveId: string;
  taskId: string | null;
  kind: string;
  actor: string;
  reason: string;
  payload: Record<string, unknown>;
  createdAt: Date;
}

export interface AeeObjectiveProgress {
  total: number;
  completed: number;
  failed: number;
  blocked: number;
  canceled: number;
  pending: number;
  queued: number;
  running: number;
  percent: number;
}

export interface AeeObjectiveSnapshot {
  objective: AeeObjectiveRecord;
  tasks: AeePlanTaskRecord[];
  progress: AeeObjectiveProgress;
  events: AeeObjectiveEventRecord[];
  decisions: AeeObjectiveDecisionRecord[];
}

export interface AeeObjectivePatch {
  status?: AeeObjectiveStatus;
  priority?: AeeObjectivePriority;
  cyclesExecuted?: number;
  deadlineAt?: Date | null;
  metadata?: Record<string, unknown>;
  updatedAt?: Date;
}

export interface AeePlanTaskPatch {
  status?: AeePlanTaskStatus;
  attempts?: number;
  workerId?: string | null;
  result?: Record<string, unknown> | null;
  resultHash?: string | null;
  error?: string | null;
  queueTaskId?: string | null;
  updatedAt?: Date;
}

/**
 * Durable orchestration persistence port. Implementations must persist the
 * objective + plan bundle atomically and apply optimistic version checks.
 */
export interface AeeOrchestrationStore {
  createObjectiveBundle(input: {
    objective: AeeObjectiveRecord;
    tasks: readonly AeePlanTaskRecord[];
    events: readonly AeeObjectiveEventRecord[];
    decisions: readonly AeeObjectiveDecisionRecord[];
  }): Promise<void> | void;
  findObjectiveByIdempotency(actorId: string, idempotencyKey: string): Promise<AeeObjectiveRecord | null> | AeeObjectiveRecord | null;
  getObjective(id: string): Promise<AeeObjectiveRecord | null> | AeeObjectiveRecord | null;
  listObjectives(limit?: number): Promise<AeeObjectiveRecord[]> | AeeObjectiveRecord[];
  updateObjective(id: string, expectedVersion: number, patch: AeeObjectivePatch): Promise<boolean> | boolean;
  getTask(id: string): Promise<AeePlanTaskRecord | null> | AeePlanTaskRecord | null;
  listTasks(objectiveId: string, limit?: number): Promise<AeePlanTaskRecord[]> | AeePlanTaskRecord[];
  updateTask(id: string, expectedVersion: number, patch: AeePlanTaskPatch): Promise<boolean> | boolean;
  /** Persist the audit event and its decision record as one atomic journal operation. */
  appendJournal(event: AeeObjectiveEventRecord, decision: AeeObjectiveDecisionRecord): Promise<void> | void;
  appendEvent(event: AeeObjectiveEventRecord): Promise<void> | void;
  appendDecision(decision: AeeObjectiveDecisionRecord): Promise<void> | void;
  listEvents(objectiveId: string, limit?: number): Promise<AeeObjectiveEventRecord[]> | AeeObjectiveEventRecord[];
  listDecisions(objectiveId: string, limit?: number): Promise<AeeObjectiveDecisionRecord[]> | AeeObjectiveDecisionRecord[];
}

export interface AeeTaskRequeueAudit {
  actorUserId: string | null;
  reason: string;
}

/** Minimal queue surface required by the execution engine. */
export interface AeeTaskQueuePort {
  registerWorker(definition: import("./workers.ts").AeeWorkerDefinition, status?: import("./workers.ts").AeeWorkerStatus, now?: Date): unknown;
  transitionWorkerStatus(workerId: string, expected: import("./workers.ts").AeeWorkerStatus, next: import("./workers.ts").AeeWorkerStatus, now?: Date): unknown;
  enqueue(task: AeeWorkerTask, maxAttempts?: number): unknown;
  claimTask(taskId: string, workerId: string, now?: Date, leaseMs?: number): unknown;
  complete(taskId: string, assignment: import("./workers.ts").AeeWorkerAssignment, result: Readonly<Record<string, unknown>>, now?: Date): unknown;
  fail(taskId: string, assignment: import("./workers.ts").AeeWorkerAssignment, error: string, now?: Date): unknown;
  requeue(taskId: string, audit: AeeTaskRequeueAudit, now?: Date): unknown;
  reapExpired(now?: Date): unknown;
  getTask(taskId: string): unknown;
  listTasks(status?: "queued" | "leased" | "completed" | "dead_letter", limit?: number): unknown;
  listWorkers(limit?: number): unknown;
}

export interface AeeQueueTaskView {
  task: AeeWorkerTask;
  status: "queued" | "leased" | "completed" | "dead_letter";
  attempts: number;
  maxAttempts: number;
  assignment: import("./workers.ts").AeeWorkerAssignment | null;
  result: Readonly<Record<string, unknown>> | null;
  lastError: string | null;
}

export interface AeeQueueWorkerView {
  id: string;
  team: import("./workers.ts").AeeWorkerDefinition["team"];
  definition: import("./workers.ts").AeeWorkerDefinition;
  status: import("./workers.ts").AeeWorkerStatus;
}

export class AeeTaskGraphError extends Error {
  readonly code:
    | "duplicate_task_id"
    | "unknown_dependency"
    | "self_dependency"
    | "dependency_cycle";
  constructor(code: AeeTaskGraphError["code"]) {
    super(`aee_task_graph_${code}`);
    this.name = "AeeTaskGraphError";
    this.code = code;
  }
}

/** Validates task identity/dependencies and rejects cycles before execution. */
export function assertAeeTaskGraph(
  tasks: readonly { id: string; dependsOn: readonly string[] }[],
): void {
  const ids = new Set<string>();
  for (const task of tasks) {
    if (ids.has(task.id)) throw new AeeTaskGraphError("duplicate_task_id");
    ids.add(task.id);
  }
  for (const task of tasks) {
    for (const dependency of task.dependsOn) {
      if (dependency === task.id) throw new AeeTaskGraphError("self_dependency");
      if (!ids.has(dependency)) throw new AeeTaskGraphError("unknown_dependency");
    }
  }
  const state = new Map<string, "visiting" | "done">();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const visit = (id: string): void => {
    const current = state.get(id);
    if (current === "done") return;
    if (current === "visiting") throw new AeeTaskGraphError("dependency_cycle");
    state.set(id, "visiting");
    const task = byId.get(id);
    if (!task) throw new AeeTaskGraphError("unknown_dependency");
    for (const dependency of task.dependsOn) visit(dependency);
    state.set(id, "done");
  };
  for (const task of tasks) visit(task.id);
}

/** Returns IDs whose dependencies all satisfy the predicate, stable by input order. */
export function selectUnblockedTaskIds(
  tasks: readonly { id: string; dependsOn: readonly string[] }[],
  isSatisfied: (taskId: string) => boolean,
): string[] {
  return tasks
    .filter((task) => task.dependsOn.every((dependency) => isSatisfied(dependency)))
    .map((task) => task.id);
}

export function computeObjectiveProgress(
  tasks: readonly Pick<AeePlanTaskRecord, "status">[],
): AeeObjectiveProgress {
  const counts = {
    pending: 0, queued: 0, running: 0, completed: 0, failed: 0, blocked: 0, canceled: 0,
  };
  for (const task of tasks) counts[task.status] += 1;
  const total = tasks.length;
  return {
    total,
    ...counts,
    percent: total === 0 ? 0 : Math.round((counts.completed / total) * 100),
  };
}
