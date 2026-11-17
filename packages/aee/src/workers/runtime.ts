import {
  AEE_WORKER_CAPABILITIES,
  evaluateAeeWorkerAssignment,
  type AeeWorkerAssignment,
  type AeeWorkerCapability,
  type AeeWorkerDefinition,
  type AeeWorkerStatus,
  type AeeWorkerTask,
} from "@axyron/aee-contracts";
import { ownPropertyDescriptors } from "./own-descriptors.ts";
import {
  REQUIRED_PROHIBITIONS,
  isWorkerCapability,
  isWorkerRisk,
  isWorkerTeam,
  matchesRequiredProhibitions,
} from "./worker-definition.ts";

export type AeeRuntimeTaskStatus = "queued" | "leased" | "completed" | "dead_letter";
export interface AeeRuntimeTaskRecord {
  task: AeeWorkerTask;
  status: AeeRuntimeTaskStatus;
  attempts: number;
  maxAttempts: number;
  assignment: AeeWorkerAssignment | null;
  result: Readonly<Record<string, unknown>> | null;
  lastError: string | null;
}
export interface AeeWorkerRuntimeOptions {
  maxAttempts?: number;
  defaultLeaseMs?: number;
  clock?: () => Date;
}
export type AeeWorkerHandler = (
  task: AeeWorkerTask,
  context: { workerId: string; fencingToken: number; leaseExpiresAt: Date },
) => Promise<Readonly<Record<string, unknown>>>;

const MAX_DATA_BYTES = 256 * 1024;
const MAX_DATA_DEPTH = 16;
const MAX_DATA_NODES = 10_000;

/** Copy only bounded, plain JSON data; reject accessors and prototype tricks. */
function cloneBoundedRecord(
  value: unknown,
  errorCode: string,
): Readonly<Record<string, unknown>> {
  let nodes = 0;
  const visit = (entry: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > MAX_DATA_NODES || depth > MAX_DATA_DEPTH) throw new Error(errorCode);
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number" && Number.isFinite(entry)) return entry;
    if (Array.isArray(entry)) {
      if (Object.getPrototypeOf(entry) !== Array.prototype
        || Object.getOwnPropertySymbols(entry).length) throw new Error(errorCode);
      const descriptors = ownPropertyDescriptors(entry);
      const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_DATA_NODES) {
        throw new Error(errorCode);
      }
      const copy: unknown[] = [];
      for (const key of Object.keys(descriptors)) {
        if (key === "length") continue;
        if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length) throw new Error(errorCode);
        const descriptor = descriptors[key as keyof typeof descriptors];
        if (!descriptor.enumerable || !("value" in descriptor)) throw new Error(errorCode);
      }
      for (let index = 0; index < length; index += 1) {
        const descriptor = descriptors[String(index) as keyof typeof descriptors];
        if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
          throw new Error(errorCode);
        }
        copy.push(visit(descriptor.value, depth + 1));
      }
      return copy;
    }
    if (typeof entry !== "object" || entry === null) throw new Error(errorCode);
    const prototype = Object.getPrototypeOf(entry);
    if (prototype !== Object.prototype && prototype !== null) throw new Error(errorCode);
    if (Object.getOwnPropertySymbols(entry).length) throw new Error(errorCode);
    const descriptors = ownPropertyDescriptors(entry);
    const copy: Record<string, unknown> = {};
    for (const [key, descriptor] of Object.entries(descriptors)) {
      if (key === "__proto__" || key === "prototype" || key === "constructor"
        || !descriptor.enumerable || !("value" in descriptor)) throw new Error(errorCode);
      Object.defineProperty(copy, key, {
        value: visit(descriptor.value, depth + 1),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return copy;
  };
  const cloned = visit(value, 0);
  if (cloned === null || typeof cloned !== "object" || Array.isArray(cloned)) {
    throw new Error(errorCode);
  }
  if (new TextEncoder().encode(JSON.stringify(cloned)).byteLength > MAX_DATA_BYTES) {
    throw new Error(errorCode);
  }
  return cloned as Readonly<Record<string, unknown>>;
}

function cloneWorkerDefinition(value: AeeWorkerDefinition): AeeWorkerDefinition {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Object.getOwnPropertySymbols(value).length) {
    throw new Error("invalid_worker_definition");
  }
  const descriptors = ownPropertyDescriptors(value);
  const expectedKeys = ["id", "name", "team", "specialty", "capabilities", "risk", "prohibited"];
  if (Object.keys(descriptors).length !== expectedKeys.length
    || Object.keys(descriptors).some((key) => !expectedKeys.includes(key))) {
    throw new Error("invalid_worker_definition");
  }
  const read = (key: keyof AeeWorkerDefinition): unknown => {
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
  const copyList = (input: unknown, code: string): string[] => {
    if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype
      || Object.getOwnPropertySymbols(input).length) throw new Error(code);
    const list: string[] = [];
    const arrayDescriptors = ownPropertyDescriptors(input);
    const length = (arrayDescriptors.length as PropertyDescriptor | undefined)?.value;
    if (!Number.isSafeInteger(length) || length < 0 || length > 128
      || Object.keys(arrayDescriptors).length !== length + 1) throw new Error(code);
    for (let index = 0; index < length; index += 1) {
      const descriptor = arrayDescriptors[String(index) as keyof typeof arrayDescriptors];
      if (!descriptor || !descriptor.enumerable || !("value" in descriptor)
        || typeof descriptor.value !== "string" || !descriptor.value.trim()) {
        throw new Error(code);
      }
      list.push(descriptor.value);
    }
    if (new Set(list).size !== list.length) throw new Error(code);
    return list;
  };
  if (typeof id !== "string" || !id.trim()
    || typeof name !== "string" || !name.trim()
    || typeof team !== "string" || !isWorkerTeam(team)
    || typeof specialty !== "string" || !specialty.trim()
    || typeof risk !== "string" || !isWorkerRisk(risk)) {
    throw new Error("invalid_worker_definition");
  }
  const safeCapabilities = copyList(capabilities, "invalid_worker_capabilities")
    .map((capability) => {
      if (!isWorkerCapability(capability)) throw new Error("invalid_worker_capabilities");
      return capability;
    });
  const safeProhibited = copyList(prohibited, "invalid_worker_prohibitions");
  if (safeCapabilities.length === 0 || !matchesRequiredProhibitions(safeProhibited)) {
    throw new Error("invalid_worker_definition");
  }
  // A worker must never receive the capability to approve governance actions,
  // even when constructed outside the validated persistent catalogue.
  if (safeCapabilities.includes("aee:governance:approve")) {
    throw new Error("worker_self_approval_capability_forbidden");
  }
  return {
    id, name, team, specialty,
    capabilities: safeCapabilities,
    risk,
    prohibited: REQUIRED_PROHIBITIONS,
  };
}

function cloneRequiredCapabilities(value: unknown): AeeWorkerTask["requiredCapabilities"] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype
    || Object.getOwnPropertySymbols(value).length) {
    throw new Error("invalid_task_capabilities");
  }
  const descriptors = ownPropertyDescriptors(value);
  const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
  if (!Number.isSafeInteger(length) || length < 1 || length > AEE_WORKER_CAPABILITIES.length
    || Object.keys(descriptors).length !== length + 1) {
    throw new Error("invalid_task_capabilities");
  }
  const capabilities: AeeWorkerCapability[] = [];
  for (let index = 0; index < length; index += 1) {
    const descriptor = descriptors[String(index)];
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)
      || typeof descriptor.value !== "string"
      || !isWorkerCapability(descriptor.value)
      || capabilities.includes(descriptor.value)) {
      throw new Error("invalid_task_capabilities");
    }
    capabilities.push(descriptor.value);
  }
  return capabilities;
}

function cloneTask(value: unknown): AeeWorkerTask {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)
    || Object.getOwnPropertySymbols(value).length) {
    throw new Error("invalid_task");
  }
  const descriptors = ownPropertyDescriptors(value);
  const expectedKeys = ["id", "type", "requiredCapabilities", "risk", "payload", "createdAt", "deadlineAt"];
  if (Object.keys(descriptors).length !== expectedKeys.length
    || Object.keys(descriptors).some((key) => !expectedKeys.includes(key))) {
    throw new Error("invalid_task");
  }
  const read = (key: string): unknown => {
    const descriptor = descriptors[key];
    if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
      throw new Error("invalid_task");
    }
    return descriptor.value;
  };
  const id = read("id");
  const type = read("type");
  const risk = read("risk");
  const createdAt = read("createdAt");
  const deadlineAt = read("deadlineAt");
  if (typeof id !== "string" || !id.trim()
    || typeof type !== "string" || !type.trim()
    || !["read_only", "proposal", "controlled_write"].includes(String(risk))) {
    throw new Error("invalid_task");
  }
  let createdAtMs: number;
  let deadlineAtMs: number;
  try {
    createdAtMs = Date.prototype.getTime.call(createdAt as Date);
    deadlineAtMs = Date.prototype.getTime.call(deadlineAt as Date);
  } catch {
    throw new Error("invalid_task_window");
  }
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(deadlineAtMs)
    || deadlineAtMs <= createdAtMs) throw new Error("invalid_task_window");
  return {
    id,
    type,
    requiredCapabilities: cloneRequiredCapabilities(read("requiredCapabilities")),
    risk: risk as AeeWorkerTask["risk"],
    payload: cloneBoundedRecord(read("payload"), "invalid_task_payload"),
    createdAt: new Date(createdAtMs),
    deadlineAt: new Date(deadlineAtMs),
  };
}

/**
 * Process-local worker runtime with explicit leases and fencing.
 * It is intentionally not a durable or distributed scheduler. Persisted queue
 * adapters and governed dispatch remain separate integration steps.
 */
export class AeeWorkerRuntime {
  private readonly definitions = new Map<string, AeeWorkerDefinition>();
  private readonly statuses = new Map<string, AeeWorkerStatus>();
  private readonly tasks = new Map<string, AeeRuntimeTaskRecord>();
  private readonly handlers = new Map<string, { handler: AeeWorkerHandler; requiredCapability: string }>();
  private readonly options: Required<Pick<AeeWorkerRuntimeOptions, "maxAttempts" | "defaultLeaseMs">>;
  private readonly clock: () => Date;
  private fencingSequence = 0;

  constructor(
    definitions: readonly AeeWorkerDefinition[],
    options: AeeWorkerRuntimeOptions = {},
  ) {
    this.options = {
      maxAttempts: options.maxAttempts ?? 3,
      defaultLeaseMs: options.defaultLeaseMs ?? 30_000,
    };
    this.clock = options.clock ?? (() => new Date());
    if (!Number.isSafeInteger(this.options.maxAttempts) || this.options.maxAttempts < 1) {
      throw new Error("invalid_max_attempts");
    }
    if (!Number.isSafeInteger(this.options.defaultLeaseMs) || this.options.defaultLeaseMs < 1) {
      throw new Error("invalid_default_lease_ms");
    }
    for (const suppliedDefinition of definitions) {
      const definition = cloneWorkerDefinition(suppliedDefinition);
      if (this.definitions.has(definition.id)) throw new Error("duplicate_worker_id");
      this.definitions.set(definition.id, definition);
      this.statuses.set(definition.id, "registered");
    }
  }

  registerHandler(
    workerId: string,
    taskType: string,
    requiredCapability: string,
    handler: AeeWorkerHandler,
  ): void {
    const worker = this.definitions.get(workerId);
    if (!worker) throw new Error("worker_not_found");
    if (typeof taskType !== "string" || !taskType.trim()
      || typeof requiredCapability !== "string"
      || !(AEE_WORKER_CAPABILITIES as readonly string[]).includes(requiredCapability)
      || !worker.capabilities.includes(requiredCapability as typeof worker.capabilities[number])
      || typeof handler !== "function") {
      throw new Error("invalid_worker_handler_contract");
    }
    const key = this.handlerKey(workerId, taskType);
    if (this.handlers.has(key)) throw new Error("worker_handler_already_registered");
    this.handlers.set(key, { handler, requiredCapability });
  }

  setWorkerStatus(workerId: string, status: AeeWorkerStatus): void {
    if (!this.definitions.has(workerId)) throw new Error("worker_not_found");
    if (!["registered", "enabled", "suspended", "retired"].includes(status)) {
      throw new Error("invalid_worker_status");
    }
    const current = this.statuses.get(workerId);
    if (!current) throw new Error("worker_not_found");
    if (current === status) return;
    const allowed: Readonly<Record<AeeWorkerStatus, readonly AeeWorkerStatus[]>> = {
      registered: ["enabled", "retired"],
      enabled: ["suspended", "retired"],
      suspended: ["enabled", "retired"],
      retired: [],
    };
    if (!allowed[current].includes(status)) {
      throw new Error("invalid_worker_status_transition");
    }
    this.statuses.set(workerId, status);
  }

  enqueue(task: AeeWorkerTask, maxAttempts = this.options.maxAttempts): AeeRuntimeTaskRecord {
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts < 1) {
      throw new Error("invalid_max_attempts");
    }
    const safeTask = cloneTask(task);
    if (this.tasks.has(safeTask.id)) throw new Error("duplicate_or_invalid_task_id");
    const record: AeeRuntimeTaskRecord = {
      task: safeTask, status: "queued", attempts: 0, maxAttempts,
      assignment: null, result: null, lastError: null,
    };
    this.tasks.set(safeTask.id, record);
    return this.snapshot(record);
  }

  claim(input: {
    workerId: string;
    now: Date;
    leaseMs?: number;
  }): AeeWorkerAssignment | null {
    const worker = this.definitions.get(input.workerId);
    if (!worker) throw new Error("worker_not_found");
    const status = this.statuses.get(input.workerId)!;
    const leaseMs = input.leaseMs ?? this.options.defaultLeaseMs;
    let nowMs: number;
    try {
      nowMs = Date.prototype.getTime.call(input.now);
    } catch {
      throw new Error("invalid_claim_window");
    }
    if (!Number.isFinite(nowMs) || !Number.isSafeInteger(leaseMs) || leaseMs < 1) {
      throw new Error("invalid_claim_window");
    }
    const leaseEndMs = nowMs + leaseMs;
    if (!Number.isFinite(leaseEndMs) || !Number.isSafeInteger(leaseEndMs)) {
      throw new Error("invalid_claim_window");
    }

    const candidates = [...this.tasks.values()]
      .filter((record) => record.status === "queued" && record.attempts < record.maxAttempts
        && this.handlers.get(this.handlerKey(input.workerId, record.task.type)) !== undefined
        && record.task.requiredCapabilities.includes(
          this.handlers.get(this.handlerKey(input.workerId, record.task.type))!.requiredCapability as typeof record.task.requiredCapabilities[number],
        ))
      .sort((a, b) => a.task.createdAt.getTime() - b.task.createdAt.getTime()
        || a.task.id.localeCompare(b.task.id));

    for (const record of candidates) {
      const leaseExpiresAt = new Date(Math.min(
        leaseEndMs,
        record.task.deadlineAt.getTime(),
      ));
      const decision = evaluateAeeWorkerAssignment({
        worker, status, task: record.task, now: new Date(nowMs), leaseExpiresAt,
      });
      if (!decision.allowed) continue;
      if (this.fencingSequence >= Number.MAX_SAFE_INTEGER) {
        throw new Error("worker_fencing_sequence_exhausted");
      }
      const assignment: AeeWorkerAssignment = {
        taskId: record.task.id,
        workerId: input.workerId,
        assignedAt: new Date(nowMs),
        leaseExpiresAt,
        fencingToken: ++this.fencingSequence,
      };
      record.status = "leased";
      record.attempts += 1;
      record.assignment = assignment;
      record.lastError = null;
      return { ...assignment, assignedAt: new Date(assignment.assignedAt), leaseExpiresAt: new Date(assignment.leaseExpiresAt) };
    }
    return null;
  }

  async execute(taskId: string, assignment: AeeWorkerAssignment, now: Date): Promise<Readonly<Record<string, unknown>>> {
    const record = this.requireCurrentLease(taskId, assignment, now);
    const registration = this.handlers.get(this.handlerKey(assignment.workerId, record.task.type));
    if (!registration || !record.task.requiredCapabilities.includes(
      registration.requiredCapability as typeof record.task.requiredCapabilities[number],
    )) throw new Error("handler_capability_contract_mismatch");
    const result = await registration.handler(this.snapshot(record).task, {
      workerId: assignment.workerId,
      fencingToken: assignment.fencingToken,
      leaseExpiresAt: new Date(assignment.leaseExpiresAt),
    });
    // The lease may expire or be replaced while an async handler is running.
    this.requireCurrentLease(taskId, assignment, this.clock());
    const safeResult = cloneBoundedRecord(result, "invalid_worker_handler_result");
    record.status = "completed";
    record.result = safeResult;
    record.assignment = null;
    return safeResult;
  }

  complete(taskId: string, assignment: AeeWorkerAssignment, now: Date, result: Readonly<Record<string, unknown>>): void {
    const record = this.requireCurrentLease(taskId, assignment, now);
    const safeResult = cloneBoundedRecord(result, "invalid_worker_handler_result");
    record.status = "completed";
    record.result = safeResult;
    record.assignment = null;
  }

  fail(taskId: string, assignment: AeeWorkerAssignment, now: Date, error: string): void {
    if (typeof error !== "string" || !error.trim()) throw new Error("invalid_worker_error");
    const record = this.requireCurrentLease(taskId, assignment, now);
    record.lastError = error.slice(0, 2_000);
    record.assignment = null;
    record.status = record.attempts >= record.maxAttempts ? "dead_letter" : "queued";
  }

  reapExpired(now: Date): number {
    let nowMs: number;
    try {
      nowMs = Date.prototype.getTime.call(now);
    } catch {
      throw new Error("invalid_reap_time");
    }
    if (!Number.isFinite(nowMs)) throw new Error("invalid_reap_time");
    let reaped = 0;
    for (const record of this.tasks.values()) {
      if (record.status !== "leased" || !record.assignment
        || record.assignment.leaseExpiresAt.getTime() > nowMs) continue;
      record.assignment = null;
      record.lastError = record.task.deadlineAt.getTime() <= nowMs
        ? "task_deadline_expired" : "lease_expired";
      record.status = record.attempts >= record.maxAttempts
        || record.task.deadlineAt.getTime() <= nowMs ? "dead_letter" : "queued";
      reaped += 1;
    }
    return reaped;
  }

  getTask(taskId: string): AeeRuntimeTaskRecord | null {
    const record = this.tasks.get(taskId);
    return record ? this.snapshot(record) : null;
  }

  listTasks(): AeeRuntimeTaskRecord[] {
    return [...this.tasks.values()].map((record) => this.snapshot(record));
  }

  private handlerKey(workerId: string, taskType: string): string {
    return JSON.stringify([workerId, taskType]);
  }

  private requireCurrentLease(taskId: string, assignment: AeeWorkerAssignment, now: Date): AeeRuntimeTaskRecord {
    const record = this.tasks.get(taskId);
    const current = record?.assignment;
    const validAssignment = !!assignment && typeof assignment === "object"
      && typeof assignment.workerId === "string" && assignment.workerId.length > 0
      && assignment.taskId === taskId
      && Number.isSafeInteger(assignment.fencingToken) && assignment.fencingToken > 0
      && assignment.leaseExpiresAt instanceof Date
      && Number.isFinite(assignment.leaseExpiresAt.getTime());
    if (!record || record.status !== "leased" || !current || !validAssignment
      || current.workerId !== assignment.workerId
      || current.fencingToken !== assignment.fencingToken
      || current.taskId !== assignment.taskId
      || !(current.leaseExpiresAt instanceof Date)
      || !Number.isFinite(current.leaseExpiresAt.getTime())
      || current.leaseExpiresAt.getTime() !== assignment.leaseExpiresAt.getTime()
      || !(now instanceof Date) || !Number.isFinite(now.getTime())
      || current.leaseExpiresAt.getTime() <= now.getTime()) {
      throw new Error("stale_or_invalid_worker_lease");
    }
    return record;
  }

  private snapshot(record: AeeRuntimeTaskRecord): AeeRuntimeTaskRecord {
    return {
      ...record,
      task: cloneTask(record.task),
      assignment: record.assignment ? {
        ...record.assignment,
        assignedAt: new Date(record.assignment.assignedAt),
        leaseExpiresAt: new Date(record.assignment.leaseExpiresAt),
      } : null,
      result: record.result ? cloneBoundedRecord(record.result, "invalid_worker_handler_result") : null,
    };
  }
}
