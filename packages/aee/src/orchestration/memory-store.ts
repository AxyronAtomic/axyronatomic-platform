import type {
  AeeObjectiveDecisionRecord,
  AeeObjectiveEventRecord,
  AeeObjectivePatch,
  AeeObjectiveRecord,
  AeeOrchestrationStore,
  AeePlanTaskPatch,
  AeePlanTaskRecord,
} from "@axyron/aee-contracts";

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value, (_k, v) => v instanceof Date ? v.toISOString() : v)) as T;
}

function reviveDate(value: unknown): Date {
  if (value instanceof Date) return new Date(value.getTime());
  if (typeof value === "string" || typeof value === "number") {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) return date;
  }
  throw new Error("invalid_date");
}

function reviveObjective(record: AeeObjectiveRecord): AeeObjectiveRecord {
  return {
    ...record,
    deadlineAt: record.deadlineAt ? reviveDate(record.deadlineAt) : null,
    metadata: clone(record.metadata),
    createdAt: reviveDate(record.createdAt),
    updatedAt: reviveDate(record.updatedAt),
  };
}

function reviveTask(record: AeePlanTaskRecord): AeePlanTaskRecord {
  return {
    ...record,
    dependsOn: [...record.dependsOn],
    requiredCapabilities: [...record.requiredCapabilities],
    payload: clone(record.payload),
    verification: { ...record.verification, requiredResultFields: [...record.verification.requiredResultFields] },
    result: record.result ? clone(record.result) : null,
    createdAt: reviveDate(record.createdAt),
    updatedAt: reviveDate(record.updatedAt),
  };
}

/** Process-local orchestration store for tests and bounded local runtime use. */
export class InMemoryAeeOrchestrationStore implements AeeOrchestrationStore {
  private readonly objectives = new Map<string, AeeObjectiveRecord>();
  private readonly tasks = new Map<string, AeePlanTaskRecord>();
  private readonly events: AeeObjectiveEventRecord[] = [];
  private readonly decisions: AeeObjectiveDecisionRecord[] = [];
  private readonly idem = new Map<string, string>();

  createObjectiveBundle(input: {
    objective: AeeObjectiveRecord;
    tasks: readonly AeePlanTaskRecord[];
    events: readonly AeeObjectiveEventRecord[];
    decisions: readonly AeeObjectiveDecisionRecord[];
  }): void {
    if (this.objectives.has(input.objective.id)) throw new Error("objective_already_exists");
    const key = `${input.objective.actorId}::${input.objective.idempotencyKey}`;
    if (this.idem.has(key)) throw new Error("objective_idempotency_conflict");
    // Validate the complete bundle before mutating any in-memory collection.
    // This mirrors the all-or-nothing contract provided by SQLite/PostgreSQL transactions.
    const taskIds = new Set<string>();
    for (const task of input.tasks) {
      if (task.objectiveId !== input.objective.id) throw new Error("task_objective_mismatch");
      if (this.tasks.has(task.id) || taskIds.has(task.id)) throw new Error("task_already_exists");
      taskIds.add(task.id);
    }
    const objective = reviveObjective(input.objective);
    const tasks = input.tasks.map(reviveTask);
    const events = input.events.map((event) => ({
      ...event, payload: clone(event.payload), createdAt: reviveDate(event.createdAt),
    }));
    const decisions = input.decisions.map((decision) => ({
      ...decision, payload: clone(decision.payload), createdAt: reviveDate(decision.createdAt),
    }));

    this.objectives.set(input.objective.id, objective);
    for (const task of tasks) this.tasks.set(task.id, task);
    this.events.push(...events);
    this.decisions.push(...decisions);
    this.idem.set(key, input.objective.id);
  }

  findObjectiveByIdempotency(actorId: string, idempotencyKey: string): AeeObjectiveRecord | null {
    const id = this.idem.get(`${actorId}::${idempotencyKey}`);
    return id ? reviveObjective(this.objectives.get(id)!) : null;
  }

  getObjective(id: string): AeeObjectiveRecord | null {
    const objective = this.objectives.get(id);
    return objective ? reviveObjective(objective) : null;
  }

  listObjectives(limit = 100): AeeObjectiveRecord[] {
    return [...this.objectives.values()]
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .slice(0, limit)
      .map(reviveObjective);
  }

  updateObjective(id: string, expectedVersion: number, patch: AeeObjectivePatch): boolean {
    const current = this.objectives.get(id);
    if (!current || current.version !== expectedVersion) return false;
    this.objectives.set(id, reviveObjective({
      ...current,
      ...patch,
      version: current.version + 1,
      updatedAt: patch.updatedAt ?? new Date(),
    } as AeeObjectiveRecord));
    return true;
  }

  getTask(id: string): AeePlanTaskRecord | null {
    const task = this.tasks.get(id);
    return task ? reviveTask(task) : null;
  }

  listTasks(objectiveId: string, limit = 500): AeePlanTaskRecord[] {
    return [...this.tasks.values()]
      .filter((task) => task.objectiveId === objectiveId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))
      .slice(0, limit)
      .map(reviveTask);
  }

  updateTask(id: string, expectedVersion: number, patch: AeePlanTaskPatch): boolean {
    const current = this.tasks.get(id);
    if (!current || current.version !== expectedVersion) return false;
    this.tasks.set(id, reviveTask({
      ...current,
      ...patch,
      version: current.version + 1,
      updatedAt: patch.updatedAt ?? new Date(),
    } as AeePlanTaskRecord));
    return true;
  }

  appendJournal(event: AeeObjectiveEventRecord, decision: AeeObjectiveDecisionRecord): void {
    const safeEvent = { ...event, payload: clone(event.payload), createdAt: reviveDate(event.createdAt) };
    const safeDecision = { ...decision, payload: clone(decision.payload), createdAt: reviveDate(decision.createdAt) };
    this.events.push(safeEvent);
    this.decisions.push(safeDecision);
  }

  appendEvent(event: AeeObjectiveEventRecord): void {
    this.events.push({ ...event, payload: clone(event.payload), createdAt: reviveDate(event.createdAt) });
  }

  appendDecision(decision: AeeObjectiveDecisionRecord): void {
    this.decisions.push({ ...decision, payload: clone(decision.payload), createdAt: reviveDate(decision.createdAt) });
  }

  listEvents(objectiveId: string, limit = 200): AeeObjectiveEventRecord[] {
    return this.events
      .filter((event) => event.objectiveId === objectiveId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((event) => ({ ...event, payload: clone(event.payload), createdAt: reviveDate(event.createdAt) }));
  }

  listDecisions(objectiveId: string, limit = 200): AeeObjectiveDecisionRecord[] {
    return this.decisions
      .filter((decision) => decision.objectiveId === objectiveId)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, limit)
      .map((decision) => ({ ...decision, payload: clone(decision.payload), createdAt: reviveDate(decision.createdAt) }));
  }
}
