import { createHash, randomUUID } from "node:crypto";
import {
  AEE_WORKER_SCHEMA_VERSION,
  assertAeeWorkerMessageEnvelope,
  assertAeeWorkerTaskEnvelope,
  type AeeWorkerMessageEnvelope,
  type AeeWorkerResultEnvelope,
  type AeeWorkerTaskEnvelope,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";
import type { AeeWorkerCapabilityRegistry } from "./discovery.ts";

export type AeeCollaborationTaskStatus =
  | "queued"
  | "running"
  | "completed"
  | "needs_review"
  | "blocked"
  | "failed"
  | "dead_letter";

export interface AeeCollaborationTask {
  taskId: string;
  envelope: AeeWorkerTaskEnvelope;
  status: AeeCollaborationTaskStatus;
  assignedWorkerId: string;
  attemptedWorkerIds: readonly string[];
  attempts: number;
  maxAttempts: number;
  attemptToken: number;
  leaseExpiresAt: Date | null;
  resultId: string | null;
  conflictGroup: string;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface AeeCollaborationMessage {
  envelope: AeeWorkerMessageEnvelope;
  delivered: boolean;
  deliveryError: string | null;
}

export interface AeeCollaborationConflict {
  id: string;
  conflictGroup: string;
  taskIds: readonly string[];
  resultIds: readonly string[];
  digests: readonly string[];
  status: "open" | "resolved";
  resolvedTaskId: string | null;
  resolvedByWorkerId: string | null;
  createdAt: Date;
}

export interface AeeWorkerReview {
  taskId: string;
  reviewerWorkerId: string;
  producerWorkerId: string;
  independent: boolean;
  verdict: "pass" | "fail" | "needs_review";
  score: number;
  reasons: readonly string[];
  reviewedAt: Date;
}

export interface AeeWorkerExecutor {
  execute(input: {
    workerId: string;
    envelope: AeeWorkerTaskEnvelope;
    attemptToken: number;
  }): Promise<AeeWorkerResultEnvelope>;
}

interface AeeTaskWaiter {
  resolve(result: AeeWorkerResultEnvelope): void;
  reject(error: Error): void;
}

export interface AeeWorkerCollaborationOptions {
  registry: AeeWorkerCapabilityRegistry;
  executor: AeeWorkerExecutor;
  clock?: () => Date;
  defaultLeaseMs?: number;
  maxAttempts?: number;
  maxMessages?: number;
}

const TEAM_COLLABORATION: Readonly<Record<string, readonly AeeWorkerTeam[]>> = {
  coordination_central_intelligence: [
    "coordination_central_intelligence", "memory_knowledge", "research", "autonomous_learning",
    "model_training", "experimentation", "evaluation", "evolution_optimization", "cybersecurity",
    "recovery_audit",
  ],
  memory_knowledge: [
    "memory_knowledge", "coordination_central_intelligence", "research", "autonomous_learning",
    "evaluation", "recovery_audit",
  ],
  research: [
    "research", "coordination_central_intelligence", "memory_knowledge", "autonomous_learning",
    "evaluation", "experimentation", "evolution_optimization", "cybersecurity",
  ],
  autonomous_learning: [
    "autonomous_learning", "coordination_central_intelligence", "memory_knowledge", "research",
    "model_training", "evaluation",
  ],
  model_training: [
    "model_training", "coordination_central_intelligence", "autonomous_learning",
    "experimentation", "evaluation", "recovery_audit",
  ],
  experimentation: [
    "experimentation", "coordination_central_intelligence", "research", "model_training",
    "evaluation", "recovery_audit",
  ],
  evaluation: [
    "evaluation", "coordination_central_intelligence", "memory_knowledge", "research",
    "autonomous_learning", "model_training", "experimentation", "evolution_optimization",
    "cybersecurity", "recovery_audit",
  ],
  evolution_optimization: [
    "evolution_optimization", "coordination_central_intelligence", "research", "evaluation",
    "cybersecurity",
  ],
  cybersecurity: [
    "cybersecurity", "coordination_central_intelligence", "research", "evaluation",
    "evolution_optimization", "recovery_audit",
  ],
  recovery_audit: [
    "recovery_audit", "coordination_central_intelligence", "memory_knowledge",
    "model_training", "experimentation", "evaluation", "cybersecurity",
  ],
};

const LEGACY_TEAM_ALIASES: Record<string, AeeWorkerTeam> = {
  core_governance: "coordination_central_intelligence",
  security: "cybersecurity",
  software_engineering: "evolution_optimization",
  reasoning: "research",
  research_evaluation: "evaluation",
  training_operations: "model_training",
};

function canonicalTeam(team: string): AeeWorkerTeam {
  if (Object.hasOwn(TEAM_COLLABORATION, team)) return team as AeeWorkerTeam;
  return LEGACY_TEAM_ALIASES[team] ?? "coordination_central_intelligence";
}

export function assertAeeWorkerTeamsCanCollaborate(fromTeam: string, toTeam: string): void {
  const allowed = TEAM_COLLABORATION[canonicalTeam(fromTeam)] ?? [];
  if (!allowed.includes(canonicalTeam(toTeam))) {
    throw new Error("worker_collaboration_denied");
  }
}

function stableJson(value: unknown): string {
  const normalize = (input: unknown): unknown => {
    if (input instanceof Date) return input.toISOString();
    if (Array.isArray(input)) return input.map(normalize);
    if (input && typeof input === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(input as Record<string, unknown>).sort()) {
        const next = normalize((input as Record<string, unknown>)[key]);
        if (next !== undefined) out[key] = next;
      }
      return out;
    }
    return input;
  };
  return JSON.stringify(normalize(value));
}

function digest(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function taskDigest(envelope: AeeWorkerTaskEnvelope): string {
  return digest({
    taskId: envelope.taskId,
    taskType: envelope.taskType,
    objectiveId: envelope.objectiveId,
    correlationId: envelope.correlationId,
    team: envelope.team,
    targetWorkerId: envelope.targetWorkerId,
    requiredCapabilities: envelope.requiredCapabilities,
    risk: envelope.risk,
    input: envelope.input,
    deadlineAt: envelope.deadlineAt,
  });
}

function conflictGroupFor(envelope: AeeWorkerTaskEnvelope): string {
  const explicit = envelope.input.conflictKey;
  const suffix = typeof explicit === "string" && explicit.trim() ? explicit : "default";
  return `${envelope.objectiveId}:${envelope.taskType}:${suffix}`;
}

function snapshotTask(task: AeeCollaborationTask): AeeCollaborationTask {
  return {
    ...task,
    envelope: {
      ...task.envelope,
      input: JSON.parse(JSON.stringify(task.envelope.input)) as Record<string, unknown>,
      createdAt: new Date(task.envelope.createdAt),
      deadlineAt: new Date(task.envelope.deadlineAt),
    },
    attemptedWorkerIds: [...task.attemptedWorkerIds],
    leaseExpiresAt: task.leaseExpiresAt ? new Date(task.leaseExpiresAt) : null,
    createdAt: new Date(task.createdAt),
    updatedAt: new Date(task.updatedAt),
  };
}

/**
 * Process-local collaboration coordinator. It performs real in-process
 * handler execution, but it is explicitly not a distributed transport.
 * Every message, delegation and result is validated against the worker
 * registry and the team collaboration graph.
 */
export class AeeWorkerCollaboration {
  private readonly tasks = new Map<string, AeeCollaborationTask>();
  private readonly taskDigests = new Map<string, string>();
  private readonly results = new Map<string, AeeWorkerResultEnvelope>();
  private readonly messages: AeeCollaborationMessage[] = [];
  private readonly inboxes = new Map<string, AeeWorkerMessageEnvelope[]>();
  private readonly subscribers = new Map<string, Array<(message: AeeWorkerMessageEnvelope) => void | Promise<void>>>();
  private readonly conflicts = new Map<string, AeeCollaborationConflict>();
  private readonly reviews = new Map<string, AeeWorkerReview[]>();
  private readonly activeByWorker = new Map<string, number>();
  private readonly taskWaiters = new Map<string, AeeTaskWaiter[]>();
  private readonly maxAttempts: number;
  private readonly defaultLeaseMs: number;
  private readonly maxMessages: number;
  private readonly clock: () => Date;

  constructor(private readonly options: AeeWorkerCollaborationOptions) {
    this.maxAttempts = options.maxAttempts ?? 3;
    this.defaultLeaseMs = options.defaultLeaseMs ?? 30_000;
    this.maxMessages = options.maxMessages ?? 2_000;
    this.clock = options.clock ?? (() => new Date());
    if (!Number.isSafeInteger(this.maxAttempts) || this.maxAttempts < 1) {
      throw new Error("invalid_collaboration_max_attempts");
    }
    if (!Number.isSafeInteger(this.defaultLeaseMs) || this.defaultLeaseMs < 1) {
      throw new Error("invalid_collaboration_lease");
    }
  }

  private now(): Date {
    const value = this.clock();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new Error("invalid_collaboration_clock");
    }
    return new Date(value);
  }

  private requireWorker(workerId: string) {
    const descriptor = this.options.registry.get(workerId);
    if (!descriptor) throw new Error("worker_not_registered");
    return descriptor;
  }

  private assertCanCommunicate(fromWorkerId: string, toWorkerId: string): void {
    const from = this.requireWorker(fromWorkerId);
    const to = this.requireWorker(toWorkerId);
    const allowed = TEAM_COLLABORATION[canonicalTeam(from.team)] ?? [];
    if (!allowed.includes(canonicalTeam(to.team))) {
      throw new Error("worker_collaboration_denied");
    }
  }

  subscribe(workerId: string, subscriber: (message: AeeWorkerMessageEnvelope) => void | Promise<void>): () => void {
    this.requireWorker(workerId);
    if (typeof subscriber !== "function") throw new Error("invalid_message_subscriber");
    const list = this.subscribers.get(workerId) ?? [];
    list.push(subscriber);
    this.subscribers.set(workerId, list);
    return () => {
      const current = this.subscribers.get(workerId) ?? [];
      this.subscribers.set(workerId, current.filter((entry) => entry !== subscriber));
    };
  }

  async send(message: AeeWorkerMessageEnvelope): Promise<AeeCollaborationMessage> {
    assertAeeWorkerMessageEnvelope(message);
    const from = this.requireWorker(message.fromWorkerId);
    if (message.toWorkerId === null && message.toTeam === null) {
      throw new Error("invalid_worker_message_recipient");
    }
    if (message.toWorkerId !== null) this.assertCanCommunicate(message.fromWorkerId, message.toWorkerId);
    const recipients = message.toWorkerId
      ? [message.toWorkerId]
      : this.options.registry.discover({ team: message.toTeam! }).map((entry) => entry.workerId);
    if (recipients.length === 0) throw new Error("worker_message_recipient_not_found");
    let delivered = false;
    let deliveryError: string | null = null;
    for (const recipient of recipients) {
      try {
        const inbox = this.inboxes.get(recipient) ?? [];
        inbox.push({ ...message, payload: JSON.parse(JSON.stringify(message.payload)) as Record<string, unknown> });
        this.inboxes.set(recipient, inbox.slice(-200));
        for (const subscriber of this.subscribers.get(recipient) ?? []) {
          await subscriber(message);
        }
        delivered = true;
      } catch (error) {
        deliveryError = error instanceof Error ? error.message : "worker_message_delivery_failed";
      }
    }
    this.messages.push({ envelope: message, delivered, deliveryError });
    if (this.messages.length > this.maxMessages) this.messages.splice(0, this.messages.length - this.maxMessages);
    void from;
    return { envelope: message, delivered, deliveryError };
  }

  async delegate(input: {
    fromWorkerId: string;
    toWorkerId: string;
    task: AeeWorkerTaskEnvelope;
    messageId?: string;
  }): Promise<AeeCollaborationTask> {
    if (input.fromWorkerId === input.toWorkerId) throw new Error("worker_self_delegation_forbidden");
    this.requireWorker(input.fromWorkerId);
    const target = this.options.registry.requireTaskCandidate(input.task);
    if (target.workerId !== input.toWorkerId) throw new Error("worker_delegation_target_mismatch");
    this.assertCanCommunicate(input.fromWorkerId, input.toWorkerId);
    const sender = this.requireWorker(input.fromWorkerId);
    const targetDescriptor = this.requireWorker(input.toWorkerId);
    if (!sender.capabilities.includes("aee:plan")
      && canonicalTeam(sender.team) !== "coordination_central_intelligence") {
      throw new Error("worker_delegation_not_authorized");
    }
    if (!targetDescriptor.capabilities.includes("aee:read")) {
      throw new Error("worker_delegation_target_not_executable");
    }
    const message: AeeWorkerMessageEnvelope = {
      schemaVersion: AEE_WORKER_SCHEMA_VERSION,
      messageId: input.messageId ?? randomUUID(),
      kind: "delegation",
      fromWorkerId: input.fromWorkerId,
      toWorkerId: input.toWorkerId,
      toTeam: null,
      correlationId: input.task.correlationId,
      idempotencyKey: input.task.idempotencyKey,
      taskId: input.task.taskId,
      payload: { taskType: input.task.taskType, objectiveId: input.task.objectiveId },
      createdAt: this.now(),
    };
    await this.send(message);
    return this.submit(input.task);
  }

  submit(task: AeeWorkerTaskEnvelope): AeeCollaborationTask {
    assertAeeWorkerTaskEnvelope(task, this.options.registry.getContract(task.targetWorkerId) ?? undefined);
    const descriptor = this.options.registry.requireTaskCandidate(task);
    if (descriptor.workerId !== task.targetWorkerId) throw new Error("worker_task_target_mismatch");
    const existing = this.tasks.get(task.taskId);
    const nextDigest = taskDigest(task);
    if (existing) {
      if (this.taskDigests.get(task.taskId) !== nextDigest) {
        throw new Error("worker_task_idempotency_conflict");
      }
      return snapshotTask(existing);
    }
    const now = this.now();
    const record: AeeCollaborationTask = {
      taskId: task.taskId,
      envelope: {
        ...task,
        input: JSON.parse(JSON.stringify(task.input)) as Record<string, unknown>,
        createdAt: new Date(task.createdAt),
        deadlineAt: new Date(task.deadlineAt),
      },
      status: "queued",
      assignedWorkerId: task.targetWorkerId,
      attemptedWorkerIds: [],
      attempts: 0,
      maxAttempts: this.maxAttempts,
      attemptToken: 0,
      leaseExpiresAt: null,
      resultId: null,
      conflictGroup: conflictGroupFor(task),
      lastError: null,
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(record.taskId, record);
    this.taskDigests.set(record.taskId, nextDigest);
    this.pump(record.assignedWorkerId);
    return snapshotTask(record);
  }

  private pump(workerId: string): void {
    const active = this.activeByWorker.get(workerId) ?? 0;
    if (active > 0) return; // one active task per worker identity
    const candidates = [...this.tasks.values()]
      .filter((task) => task.assignedWorkerId === workerId && task.status === "queued")
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const next = candidates[0];
    if (!next) return;
    this.start(next);
  }

  private start(task: AeeCollaborationTask): void {
    task.attempts += 1;
    task.attemptToken += 1;
    task.status = "running";
    task.leaseExpiresAt = new Date(this.now().getTime() + this.defaultLeaseMs);
    task.updatedAt = this.now();
    if (!task.attemptedWorkerIds.includes(task.assignedWorkerId)) {
      task.attemptedWorkerIds = [...task.attemptedWorkerIds, task.assignedWorkerId];
    }
    const token = task.attemptToken;
    this.activeByWorker.set(task.assignedWorkerId, (this.activeByWorker.get(task.assignedWorkerId) ?? 0) + 1);
    const envelope = {
      ...task.envelope,
      input: JSON.parse(JSON.stringify(task.envelope.input)) as Record<string, unknown>,
    };
    const run = Promise.resolve(this.options.executor.execute({
      workerId: task.assignedWorkerId,
      envelope,
      attemptToken: token,
    })).then((result) => {
      this.acceptResult(task.taskId, token, result);
      return result;
    }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "worker_execution_failed";
      this.acceptFailure(task.taskId, token, message);
      throw error;
    }).finally(() => {
      const active = (this.activeByWorker.get(task.assignedWorkerId) ?? 1) - 1;
      if (active <= 0) this.activeByWorker.delete(task.assignedWorkerId);
      else this.activeByWorker.set(task.assignedWorkerId, active);
      this.pump(task.assignedWorkerId);
    });
    // Prevent unhandled rejection when callers only use awaitTask().
    run.catch(() => {});
  }

  renewLease(taskId: string, attemptToken: number, leaseMs = this.defaultLeaseMs): AeeCollaborationTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error("worker_task_not_found");
    if (!Number.isSafeInteger(attemptToken) || attemptToken < 1) {
      throw new Error("invalid_attempt_token");
    }
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1) {
      throw new Error("invalid_collaboration_lease");
    }
    if (task.status !== "running" || task.attemptToken !== attemptToken) {
      throw new Error("stale_worker_lease");
    }
    const now = this.now();
    if (task.leaseExpiresAt && task.leaseExpiresAt.getTime() <= now.getTime()) {
      throw new Error("worker_lease_expired");
    }
    task.leaseExpiresAt = new Date(now.getTime() + leaseMs);
    task.updatedAt = now;
    return snapshotTask(task);
  }

  private resolveTaskWaiters(taskId: string, result: AeeWorkerResultEnvelope): void {
    const waiters = this.taskWaiters.get(taskId) ?? [];
    this.taskWaiters.delete(taskId);
    for (const waiter of waiters) waiter.resolve(result);
  }

  private rejectTaskWaiters(taskId: string, error: Error): void {
    const waiters = this.taskWaiters.get(taskId) ?? [];
    this.taskWaiters.delete(taskId);
    for (const waiter of waiters) waiter.reject(error);
  }

  private acceptResult(taskId: string, token: number, result: AeeWorkerResultEnvelope): void {
    const task = this.tasks.get(taskId);
    if (!task || task.attemptToken !== token || task.status !== "running") {
      throw new Error("stale_worker_collaboration_result");
    }
    if (result.taskId !== taskId || result.producerWorkerId !== task.assignedWorkerId) {
      throw new Error("worker_result_identity_mismatch");
    }
    this.results.set(result.resultId, result);
    task.resultId = result.resultId;
    task.status = result.status === "succeeded"
      ? "completed"
      : result.status === "blocked" ? "blocked"
      : result.status === "failed" ? "failed" : "needs_review";
    task.leaseExpiresAt = null;
    task.lastError = null;
    task.updatedAt = this.now();
    this.detectConflict(task, result);
    this.resolveTaskWaiters(taskId, result);
  }

  private acceptFailure(taskId: string, token: number, error: string): void {
    const task = this.tasks.get(taskId);
    if (!task || task.attemptToken !== token || task.status !== "running") return;
    task.lastError = error.slice(0, 2_000);
    task.leaseExpiresAt = null;
    task.updatedAt = this.now();
    if (task.attempts >= task.maxAttempts || task.envelope.deadlineAt.getTime() <= this.now().getTime()) {
      task.status = "dead_letter";
      this.rejectTaskWaiters(taskId, new Error(task.lastError ?? "worker_task_dead_letter"));
      return;
    }
    task.status = "queued";
    try {
      this.reassign(taskId, { reason: "execution_failed" });
    } catch {
      task.status = "dead_letter";
      this.rejectTaskWaiters(taskId, new Error(task.lastError ?? "worker_reassignment_unavailable"));
    }
  }

  private detectConflict(task: AeeCollaborationTask, result: AeeWorkerResultEnvelope): void {
    const peers = [...this.tasks.values()].filter((entry) => entry.taskId !== task.taskId
      && entry.conflictGroup === task.conflictGroup
      && entry.status === "completed" && entry.resultId);
    for (const peer of peers) {
      const peerResult = this.results.get(peer.resultId!);
      if (!peerResult) continue;
      const peerDigest = digest(peerResult.output);
      const currentDigest = digest(result.output);
      if (peerDigest === currentDigest) continue;
      const existing = [...this.conflicts.values()].find((conflict) =>
        conflict.conflictGroup === task.conflictGroup
        && conflict.status === "open"
        && conflict.taskIds.includes(peer.taskId));
      if (existing) {
        if (!existing.taskIds.includes(task.taskId)) {
          (existing.taskIds as string[]).push(task.taskId);
          (existing.resultIds as string[]).push(result.resultId);
          (existing.digests as string[]).push(currentDigest);
        }
        continue;
      }
      const conflict: AeeCollaborationConflict = {
        id: randomUUID(),
        conflictGroup: task.conflictGroup,
        taskIds: [peer.taskId, task.taskId],
        resultIds: [peer.resultId!, result.resultId],
        digests: [peerDigest, currentDigest],
        status: "open",
        resolvedTaskId: null,
        resolvedByWorkerId: null,
        createdAt: this.now(),
      };
      this.conflicts.set(conflict.id, conflict);
    }
  }

  async awaitTask(taskId: string): Promise<AeeWorkerResultEnvelope> {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error("worker_task_not_found");
    if (task.resultId) {
      const result = this.results.get(task.resultId);
      if (result) return result;
    }
    if (task.status === "dead_letter" || task.status === "failed") {
      throw new Error(task.lastError ?? "worker_task_terminal_without_result");
    }
    return new Promise<AeeWorkerResultEnvelope>((resolve, reject) => {
      const waiters = this.taskWaiters.get(taskId) ?? [];
      waiters.push({ resolve, reject });
      this.taskWaiters.set(taskId, waiters);
    });
  }

  getTask(taskId: string): AeeCollaborationTask | null {
    const task = this.tasks.get(taskId);
    return task ? snapshotTask(task) : null;
  }

  getResult(resultId: string): AeeWorkerResultEnvelope | null {
    return this.results.get(resultId) ?? null;
  }

  listTasks(status?: AeeCollaborationTaskStatus): AeeCollaborationTask[] {
    return [...this.tasks.values()]
      .filter((task) => status === undefined || task.status === status)
      .map(snapshotTask);
  }

  listMessages(workerId?: string): AeeCollaborationMessage[] {
    if (workerId === undefined) return this.messages.map((entry) => ({ ...entry }));
    return this.messages.filter((entry) =>
      entry.envelope.fromWorkerId === workerId || entry.envelope.toWorkerId === workerId
      || (entry.envelope.toTeam !== null && canonicalTeam(entry.envelope.toTeam) === canonicalTeam(this.requireWorker(workerId).team)));
  }

  mailbox(workerId: string): readonly AeeWorkerMessageEnvelope[] {
    this.requireWorker(workerId);
    return (this.inboxes.get(workerId) ?? []).map((message) => ({
      ...message,
      payload: JSON.parse(JSON.stringify(message.payload)) as Record<string, unknown>,
    }));
  }

  reassign(taskId: string, options: { reason?: string; excludeWorkerIds?: readonly string[] } = {}): AeeCollaborationTask {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error("worker_task_not_found");
    if (task.status === "completed") throw new Error("worker_task_already_completed");
    if (task.attempts >= task.maxAttempts) throw new Error("worker_task_retry_budget_exhausted");
    if (task.envelope.deadlineAt.getTime() <= this.now().getTime()) {
      task.status = "dead_letter";
      task.lastError = "task_deadline_expired";
      task.updatedAt = this.now();
      this.rejectTaskWaiters(taskId, new Error(task.lastError));
      throw new Error("worker_task_deadline_expired");
    }
    const excluded = new Set([...task.attemptedWorkerIds, ...(options.excludeWorkerIds ?? [])]);
    let candidates = this.options.registry.discover({
      capabilities: task.envelope.requiredCapabilities,
      taskType: task.envelope.taskType,
      team: task.envelope.team,
    }).filter((entry) => !excluded.has(entry.workerId));
    if (candidates.length === 0) {
      // No peer supports this task type. A bounded retry of the same worker is
      // safer than silently changing the task's semantics.
      const current = this.options.registry.get(task.assignedWorkerId);
      if (current?.implemented && current.integrated
        && current.taskTypes.includes(task.envelope.taskType)
        && task.envelope.requiredCapabilities.every((capability) => current.capabilities.includes(capability))) {
        candidates = [current];
      }
    }
    const next = candidates[0];
    if (!next) {
      task.status = "dead_letter";
      task.lastError = options.reason ? `reassign_failed:${options.reason}` : "no_eligible_worker";
      task.updatedAt = this.now();
      this.rejectTaskWaiters(taskId, new Error(task.lastError));
      throw new Error("worker_reassignment_unavailable");
    }
    const reassignedEnvelope: AeeWorkerTaskEnvelope = {
      ...task.envelope,
      targetWorkerId: next.workerId,
      attempts: task.attempts,
    };
    assertAeeWorkerTaskEnvelope(reassignedEnvelope, this.options.registry.getContract(next.workerId) ?? undefined);
    task.envelope = reassignedEnvelope;
    task.assignedWorkerId = next.workerId;
    task.status = "queued";
    task.attemptToken += 1;
    task.leaseExpiresAt = null;
    task.lastError = options.reason ? options.reason.slice(0, 2_000) : null;
    task.updatedAt = this.now();
    this.pump(next.workerId);
    return snapshotTask(task);
  }

  supervise(now = this.now()): {
    expired: number;
    reassigned: number;
    deadLettered: number;
    conflicts: number;
  } {
    const at = new Date(now);
    if (!Number.isFinite(at.getTime())) throw new Error("invalid_supervision_time");
    let expired = 0;
    let reassigned = 0;
    let deadLettered = 0;
    for (const task of this.tasks.values()) {
      if (task.status === "running" && task.leaseExpiresAt && task.leaseExpiresAt.getTime() <= at.getTime()) {
        expired += 1;
        task.attemptToken += 1; // fence the in-flight result
        task.leaseExpiresAt = null;
        task.status = "queued";
        task.lastError = "lease_expired";
        task.updatedAt = at;
        try {
          this.reassign(task.taskId, { reason: "lease_expired" });
          reassigned += 1;
        } catch {
          task.status = "dead_letter";
          this.rejectTaskWaiters(task.taskId, new Error(task.lastError ?? "worker_reassignment_unavailable"));
          deadLettered += 1;
        }
      }
      if (task.status === "queued" && task.envelope.deadlineAt.getTime() <= at.getTime()) {
        task.status = "dead_letter";
        task.lastError = "task_deadline_expired";
        task.updatedAt = at;
        this.rejectTaskWaiters(task.taskId, new Error(task.lastError));
        deadLettered += 1;
      }
    }
    return { expired, reassigned, deadLettered, conflicts: this.listConflicts("open").length };
  }

  review(taskId: string, reviewerWorkerId: string): AeeWorkerReview {
    const task = this.tasks.get(taskId);
    if (!task) throw new Error("worker_task_not_found");
    if (!task.resultId) throw new Error("worker_result_unavailable");
    const result = this.results.get(task.resultId);
    if (!result) throw new Error("worker_result_unavailable");
    const reviewer = this.requireWorker(reviewerWorkerId);
    if (reviewerWorkerId === result.producerWorkerId) throw new Error("worker_self_review_forbidden");
    if (!reviewer.capabilities.includes("aee:evaluate")) {
      throw new Error("worker_review_capability_denied");
    }
    const reasons: string[] = [];
    let score = Math.round(result.confidence * 60);
    if (result.evidence.length > 0) score += 20; else reasons.push("missing evidence");
    if (result.engineCalls.length > 0) score += 10; else reasons.push("no engine invocation evidence");
    if (result.status === "succeeded") score += 10;
    else reasons.push(`result status: ${result.status}`);
    score = Math.max(0, Math.min(100, score));
    const verdict = score >= 70 ? "pass" : score >= 40 ? "needs_review" : "fail";
    const review: AeeWorkerReview = {
      taskId,
      reviewerWorkerId,
      producerWorkerId: result.producerWorkerId,
      independent: true,
      verdict,
      score,
      reasons: reasons.length ? reasons : ["independent review completed"],
      reviewedAt: this.now(),
    };
    const list = this.reviews.get(taskId) ?? [];
    list.push(review);
    this.reviews.set(taskId, list);
    if (verdict === "pass" && task.status === "needs_review") task.status = "completed";
    return review;
  }

  listReviews(taskId?: string): AeeWorkerReview[] {
    if (taskId) return (this.reviews.get(taskId) ?? []).map((review) => ({ ...review, reasons: [...review.reasons] }));
    return [...this.reviews.values()].flat().map((review) => ({ ...review, reasons: [...review.reasons] }));
  }

  listConflicts(status?: "open" | "resolved"): AeeCollaborationConflict[] {
    return [...this.conflicts.values()]
      .filter((conflict) => status === undefined || conflict.status === status)
      .map((conflict) => ({
        ...conflict,
        taskIds: [...conflict.taskIds],
        resultIds: [...conflict.resultIds],
        digests: [...conflict.digests],
      }));
  }

  resolveConflict(conflictId: string, reviewerWorkerId: string, chosenTaskId: string): AeeCollaborationConflict {
    const conflict = this.conflicts.get(conflictId);
    if (!conflict) throw new Error("worker_conflict_not_found");
    if (conflict.status === "resolved") return { ...conflict };
    if (!conflict.taskIds.includes(chosenTaskId)) throw new Error("worker_conflict_choice_invalid");
    const reviewer = this.requireWorker(reviewerWorkerId);
    if (!reviewer.capabilities.includes("aee:evaluate")) throw new Error("worker_conflict_review_capability_denied");
    const chosen = this.tasks.get(chosenTaskId);
    if (!chosen?.resultId) throw new Error("worker_conflict_choice_unavailable");
    const chosenResult = this.results.get(chosen.resultId);
    if (!chosenResult) throw new Error("worker_conflict_choice_unavailable");
    if (reviewerWorkerId === chosenResult.producerWorkerId) throw new Error("worker_self_review_forbidden");
    const other = conflict.taskIds.find((taskId) => taskId !== chosenTaskId);
    if (other) {
      const otherTask = this.tasks.get(other);
      if (otherTask && otherTask.resultId) {
        const otherResult = this.results.get(otherTask.resultId);
        if (otherResult?.producerWorkerId === reviewerWorkerId) {
          throw new Error("worker_conflict_reviewer_not_independent");
        }
      }
    }
    conflict.status = "resolved";
    conflict.resolvedTaskId = chosenTaskId;
    conflict.resolvedByWorkerId = reviewerWorkerId;
    for (const taskId of conflict.taskIds) {
      const task = this.tasks.get(taskId);
      if (task?.status === "needs_review") task.status = "blocked";
    }
    chosen.status = "completed";
    return {
      ...conflict,
      taskIds: [...conflict.taskIds],
      resultIds: [...conflict.resultIds],
      digests: [...conflict.digests],
    };
  }

  trackObjective(objectiveId: string): {
    objectiveId: string;
    tasks: AeeCollaborationTask[];
    results: AeeWorkerResultEnvelope[];
    messages: AeeCollaborationMessage[];
    reviews: AeeWorkerReview[];
  } {
    const tasks = [...this.tasks.values()].filter((task) => task.envelope.objectiveId === objectiveId);
    const resultIds = new Set(tasks.map((task) => task.resultId).filter((id): id is string => !!id));
    return {
      objectiveId,
      tasks: tasks.map(snapshotTask),
      results: [...resultIds].map((id) => this.results.get(id)!).filter(Boolean),
      messages: this.messages.filter((entry) => entry.envelope.correlationId === objectiveId
        || tasks.some((task) => task.envelope.correlationId === entry.envelope.correlationId)),
      reviews: tasks.flatMap((task) => this.reviews.get(task.taskId) ?? []),
    };
  }

  stats(): {
    tasks: number;
    byStatus: Record<AeeCollaborationTaskStatus, number>;
    messages: number;
    openConflicts: number;
    reviews: number;
    activeWorkers: number;
  } {
    const byStatus: Record<AeeCollaborationTaskStatus, number> = {
      queued: 0, running: 0, completed: 0, needs_review: 0, blocked: 0, failed: 0, dead_letter: 0,
    };
    for (const task of this.tasks.values()) byStatus[task.status] += 1;
    return {
      tasks: this.tasks.size,
      byStatus,
      messages: this.messages.length,
      openConflicts: this.listConflicts("open").length,
      reviews: this.listReviews().length,
      activeWorkers: this.activeByWorker.size,
    };
  }
}
