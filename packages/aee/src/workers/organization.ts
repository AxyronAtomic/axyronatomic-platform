import { createHash, randomUUID } from "node:crypto";
import {
  AEE_WORKER_SCHEMA_VERSION,
  assertAeeWorkerResultEnvelope,
  assertAeeWorkerTaskEnvelope,
  type AeeWorkerEngineCall,
  type AeeWorkerResultEnvelope,
  type AeeWorkerTaskEnvelope,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";
import type { AeeEngineInvoker } from "./engine-adapter.ts";
import type { AeeWorkerContractHandler } from "./implementations.ts";
import { createAeeWorkerHandlers } from "./implementations.ts";
import { AeeWorkerCapabilityRegistry, type AeeWorkerDiscoveryFilter } from "./discovery.ts";
import {
  AeeWorkerCollaboration,
  type AeeCollaborationConflict,
  type AeeCollaborationMessage,
  type AeeCollaborationTask,
  type AeeCollaborationTaskStatus,
  type AeeWorkerExecutor,
  type AeeWorkerReview,
} from "./collaboration.ts";

export interface AeeWorkerOrganizationOptions {
  invoker: AeeEngineInvoker;
  handlers?: Readonly<Record<string, AeeWorkerContractHandler>>;
  registry?: AeeWorkerCapabilityRegistry;
  clock?: () => Date;
  defaultLeaseMs?: number;
  maxAttempts?: number;
  maxMessages?: number;
}

function evidenceDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * Composition root for the 30-worker organization. It keeps the existing
 * engine layer as the only source of engine logic and wires the durable
 * worker runtime concepts into a real in-process collaboration coordinator.
 */
export class AeeWorkerOrganization {
  readonly handlers: Readonly<Record<string, AeeWorkerContractHandler>>;
  readonly registry: AeeWorkerCapabilityRegistry;
  readonly collaboration: AeeWorkerCollaboration;
  private readonly invoker: AeeEngineInvoker;
  private readonly clock: () => Date;

  constructor(options: AeeWorkerOrganizationOptions) {
    this.invoker = options.invoker;
    this.clock = options.clock ?? (() => new Date());
    this.handlers = options.handlers ?? createAeeWorkerHandlers(options.invoker);
    this.registry = options.registry ?? new AeeWorkerCapabilityRegistry(
      undefined, undefined, this.handlers, this.invoker,
    );
    const executor: AeeWorkerExecutor = {
      execute: (input) => this.execute(input.workerId, input.envelope, input.attemptToken),
    };
    this.collaboration = new AeeWorkerCollaboration({
      registry: this.registry,
      executor,
      clock: this.clock,
      defaultLeaseMs: options.defaultLeaseMs,
      maxAttempts: options.maxAttempts,
      maxMessages: options.maxMessages,
    });
  }

  private async execute(
    workerId: string,
    envelope: AeeWorkerTaskEnvelope,
    attemptToken: number,
  ): Promise<AeeWorkerResultEnvelope> {
    this.registry.requireTaskCandidate(envelope);
    const contract = this.registry.getContract(workerId);
    if (!contract) throw new Error("worker_contract_not_found");
    const handler = this.handlers[workerId];
    if (typeof handler !== "function") throw new Error("worker_handler_not_found");
    const invoker = this.invoker;
    const engineCalls: AeeWorkerEngineCall[] = [];
    const output = await handler(envelope.input, {
      workerId,
      taskId: envelope.taskId,
      correlationId: envelope.correlationId,
      objectiveId: envelope.objectiveId,
      producerWorkerId: envelope.producerWorkerId,
      contract,
      async invoke(input) {
        const result = await invoker.invoke({
          workerId,
          engine: input.engine,
          operation: input.operation,
          input: {
            ...input.input,
            taskId: envelope.taskId,
            correlationId: envelope.correlationId,
            objectiveId: envelope.objectiveId,
            attemptToken,
          },
        });
        engineCalls.push({
          engine: result.engine,
          operation: result.operation,
          outcome: "succeeded",
          referenceId: result.referenceId,
        });
        return { referenceId: result.referenceId, output: result.output };
      },
    });
    const succeededCalls = output.engineCalls.length > 0 ? output.engineCalls : engineCalls;
    const evidence = succeededCalls
      .filter((call) => call.referenceId)
      .map((call) => ({
        kind: "engine_reference",
        reference: call.referenceId!,
        digest: evidenceDigest({
          engine: call.engine,
          operation: call.operation,
          referenceId: call.referenceId,
        }),
      }));
    if (evidence.length === 0) {
      evidence.push({
        kind: "worker_result",
        reference: `worker:${workerId}:task:${envelope.taskId}`,
        digest: evidenceDigest({ workerId, taskId: envelope.taskId, output: output.result }),
      });
    }
    const result: AeeWorkerResultEnvelope = {
      schemaVersion: AEE_WORKER_SCHEMA_VERSION,
      resultId: randomUUID(),
      taskId: envelope.taskId,
      correlationId: envelope.correlationId,
      objectiveId: envelope.objectiveId,
      producerWorkerId: workerId,
      status: output.status === "completed" ? "succeeded" : output.status,
      output: {
        summary: output.summary,
        status: output.status,
        findings: output.findings,
        artifacts: output.artifacts,
        result: output.result,
        confidence: output.confidence,
        warnings: output.warnings,
      },
      evidence,
      engineCalls: succeededCalls,
      confidence: output.confidence,
      warnings: output.warnings,
      producedAt: this.clock(),
    };
    assertAeeWorkerResultEnvelope(result, contract);
    return result;
  }

  /**
   * Executes one worker contract directly through the real engine adapter.
   * Callers must already hold a durable, fenced lease for the task; this
   * method is the execution bridge used by the central orchestrator and does
   * not create a second in-memory scheduler.
   */
  async executeContractTask(input: {
    workerId: string;
    taskId: string;
    objectiveId: string;
    correlationId: string;
    idempotencyKey: string;
    producerWorkerId?: string | null;
    input: Readonly<Record<string, unknown>>;
    requiredCapabilities: AeeWorkerTaskEnvelope["requiredCapabilities"];
    risk: AeeWorkerTaskEnvelope["risk"];
    deadlineAt: Date;
    createdAt?: Date;
    attempts?: number;
    attemptToken?: number;
    evidenceRequired?: boolean;
    requestedEngine?: AeeWorkerTaskEnvelope["requestedEngine"];
  }): Promise<AeeWorkerResultEnvelope> {
    const definition = this.registry.getDefinition(input.workerId);
    const contract = this.registry.getContract(input.workerId);
    if (!definition || !contract) throw new Error("worker_contract_not_found");
    const createdAt = input.createdAt ? new Date(input.createdAt) : this.clock();
    const envelope: AeeWorkerTaskEnvelope = {
      schemaVersion: AEE_WORKER_SCHEMA_VERSION,
      taskId: input.taskId,
      taskType: contract.taskTypes[0]!,
      objectiveId: input.objectiveId,
      correlationId: input.correlationId,
      idempotencyKey: input.idempotencyKey,
      producerWorkerId: input.producerWorkerId ?? null,
      targetWorkerId: input.workerId,
      team: definition.team,
      requiredCapabilities: [...input.requiredCapabilities],
      risk: input.risk,
      input: JSON.parse(JSON.stringify(input.input)) as Record<string, unknown>,
      createdAt,
      deadlineAt: new Date(input.deadlineAt),
      attempts: input.attempts ?? 0,
      evidenceRequired: input.evidenceRequired ?? contract.evidenceRequired,
      requestedEngine: input.requestedEngine ?? null,
    };
    assertAeeWorkerTaskEnvelope(envelope, contract);
    const attemptToken = input.attemptToken ?? 1;
    if (!Number.isSafeInteger(attemptToken) || attemptToken < 1) {
      throw new Error("invalid_attempt_token");
    }
    return this.execute(input.workerId, envelope, attemptToken);
  }

  submit(task: AeeWorkerTaskEnvelope): AeeCollaborationTask {
    return this.collaboration.submit(task);
  }

  delegate(input: {
    fromWorkerId: string;
    toWorkerId: string;
    task: AeeWorkerTaskEnvelope;
    messageId?: string;
  }): Promise<AeeCollaborationTask> {
    return this.collaboration.delegate(input);
  }

  awaitTask(taskId: string): Promise<AeeWorkerResultEnvelope> {
    return this.collaboration.awaitTask(taskId);
  }

  send(message: Parameters<AeeWorkerCollaboration["send"]>[0]): Promise<AeeCollaborationMessage> {
    return this.collaboration.send(message);
  }

  discover(filter: AeeWorkerDiscoveryFilter = {}) {
    return this.registry.discover(filter);
  }

  findForTask(task: Pick<AeeWorkerTaskEnvelope, "requiredCapabilities" | "taskType" | "team">) {
    return this.registry.findForTask(task);
  }

  reassign(taskId: string, options?: Parameters<AeeWorkerCollaboration["reassign"]>[1]): AeeCollaborationTask {
    return this.collaboration.reassign(taskId, options);
  }

  supervise(now?: Date) {
    return this.collaboration.supervise(now);
  }

  review(taskId: string, reviewerWorkerId: string): AeeWorkerReview {
    return this.collaboration.review(taskId, reviewerWorkerId);
  }

  resolveConflict(conflictId: string, reviewerWorkerId: string, chosenTaskId: string): AeeCollaborationConflict {
    return this.collaboration.resolveConflict(conflictId, reviewerWorkerId, chosenTaskId);
  }

  listTasks(status?: AeeCollaborationTaskStatus): AeeCollaborationTask[] {
    return this.collaboration.listTasks(status);
  }

  listConflicts(status?: "open" | "resolved"): AeeCollaborationConflict[] {
    return this.collaboration.listConflicts(status);
  }

  mailbox(workerId: string) {
    return this.collaboration.mailbox(workerId);
  }

  trackObjective(objectiveId: string) {
    return this.collaboration.trackObjective(objectiveId);
  }

  stats() {
    return this.collaboration.stats();
  }

  coverage() {
    return this.registry.coverage(this.invoker);
  }

  capabilityInventory() {
    return this.registry.capabilityInventory();
  }

  worker(workerId: string) {
    return this.registry.get(workerId);
  }

  workersByTeam(team: AeeWorkerTeam) {
    return this.registry.discover({ team });
  }
}
