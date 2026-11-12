import type { AeeWorkerTask, AeeWorkerStatus } from "@axyron/aee-contracts";
import type { AuthorizationService, AuthorizationResult } from "../authorization/service.ts";
import type { PostgresAeeWorkerQueue } from "@axyron/db";

export interface AeeWorkerGovernanceRequest {
  actorId: string;
  action: "worker_enable" | "worker_suspend" | "worker_retire" | "worker_task_enqueue";
  resourceId: string;
  payload: Record<string, unknown>;
  nonce: string;
  idempotencyKey: string;
}

/** Bridges durable human authorization decisions to worker queue mutations. */
export class AeeWorkerGovernance {
  constructor(
    private readonly authorization: Pick<AuthorizationService, "authorize" | "consumeForAction">,
    private readonly queue: Pick<PostgresAeeWorkerQueue, "transitionWorkerStatus" | "enqueue" | "getTask">,
  ) {}

  request(input: AeeWorkerGovernanceRequest): Promise<AuthorizationResult> {
    return this.authorization.authorize({
      actorId: input.actorId, engine: "atomic_core", action: input.action,
      resource: { type: "aee_worker", id: input.resourceId },
      payload: input.payload, nonce: input.nonce, idempotencyKey: input.idempotencyKey,
    });
  }

  async transition(input: AeeWorkerGovernanceRequest & {
    action: "worker_enable" | "worker_suspend" | "worker_retire";
    expected: AeeWorkerStatus;
    next: AeeWorkerStatus;
    requestId: string;
    consumeNonce: string;
  }): Promise<void> {
    const payload = { workerId: input.resourceId, expected: input.expected, next: input.next };
    if (JSON.stringify(payload) !== JSON.stringify(input.payload)) throw new Error("worker_authorization_payload_mismatch");
    const consumed = await this.authorization.consumeForAction({
      requestId: input.requestId, actorId: input.actorId, nonce: input.consumeNonce,
      engine: "atomic_core", action: input.action,
      resource: { type: "aee_worker", id: input.resourceId }, payload, allowConsumedReplay: true,
    });
    if (!consumed.consumed) throw new Error("worker_authorization_not_consumed");
    await this.queue.transitionWorkerStatus(input.resourceId, input.expected, input.next);
  }

  async enqueue(input: AeeWorkerGovernanceRequest & {
    action: "worker_task_enqueue";
    task: AeeWorkerTask;
    requestId: string;
    consumeNonce: string;
    maxAttempts?: number;
  }) {
    if (input.resourceId !== input.task.id) throw new Error("worker_task_resource_mismatch");
    const payload = { task: input.task, maxAttempts: input.maxAttempts ?? 3 };
    if (JSON.stringify(payload) !== JSON.stringify(input.payload)) throw new Error("worker_authorization_payload_mismatch");
    const consumed = await this.authorization.consumeForAction({
      requestId: input.requestId, actorId: input.actorId, nonce: input.consumeNonce,
      engine: "atomic_core", action: input.action,
      resource: { type: "aee_worker", id: input.resourceId }, payload,
      allowConsumedReplay: true,
    });
    if (!consumed.consumed) throw new Error("worker_authorization_not_consumed");
    const existing = await this.queue.getTask(input.task.id);
    if (existing) {
      if (JSON.stringify(existing.task) !== JSON.stringify(input.task)
        || existing.maxAttempts !== (input.maxAttempts ?? 3)) {
        throw new Error("worker_task_idempotency_conflict");
      }
      return existing;
    }
    return this.queue.enqueue(input.task, input.maxAttempts ?? 3);
  }
}