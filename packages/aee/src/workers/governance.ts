import type { AeeWorkerTask } from "@axyron/aee-contracts";
import type { AuthorizationService, AuthorizationResult } from "../authorization/service.ts";

function matchesTransitionPayload(payload: Record<string, unknown>, expected: {
  workerId: string;
  expected: "registered" | "enabled" | "suspended";
  next: "enabled" | "suspended" | "retired";
}): boolean {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)
    || (Object.getPrototypeOf(payload) !== Object.prototype
      && Object.getPrototypeOf(payload) !== null)
    || Object.getOwnPropertySymbols(payload).length) return false;
  const descriptors = Object.getOwnPropertyDescriptors(payload);
  const keys = Object.keys(descriptors);
  if (keys.length !== 3 || !["workerId", "expected", "next"].every((key) => keys.includes(key))) {
    return false;
  }
  for (const key of keys) {
    const descriptor = descriptors[key];
    if (!descriptor.enumerable || !("value" in descriptor)) return false;
  }
  return descriptors.workerId.value === expected.workerId
    && descriptors.expected.value === expected.expected
    && descriptors.next.value === expected.next;
}

export interface AeeWorkerGovernanceRequest {
  actorId: string;
  action: "worker_enable" | "worker_suspend" | "worker_retire" | "worker_task_enqueue" | "worker_dispatch";
  resourceId: string;
  payload: Record<string, unknown>;
  nonce: string;
  idempotencyKey: string;
}

export interface AeeWorkerGovernedExecutor {
  transition(input: {
    requestId: string;
    actorId: string;
    nonce: string;
    workerId: string;
    expected: "registered" | "enabled" | "suspended";
    next: "enabled" | "suspended" | "retired";
  }): Promise<void>;
  enqueue(input: {
    requestId: string;
    actorId: string;
    nonce: string;
    task: AeeWorkerTask;
    maxAttempts: number;
  }): Promise<unknown>;
}

/**
 * Requests human authorization, then delegates mutation to an executor that
 * must atomically consume that authorization with the durable DB write.
 * No split consume-then-mutate fallback is provided.
 */
export class AeeWorkerGovernance {
  constructor(
    private readonly authorization: Pick<AuthorizationService, "authorize">,
    private readonly executor: AeeWorkerGovernedExecutor,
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
    expected: "registered" | "enabled" | "suspended";
    next: "enabled" | "suspended" | "retired";
    requestId: string;
    consumeNonce: string;
  }): Promise<void> {
    const validTransition =
      (input.action === "worker_enable" && input.next === "enabled"
        && (input.expected === "registered" || input.expected === "suspended"))
      || (input.action === "worker_suspend" && input.expected === "enabled" && input.next === "suspended")
      || (input.action === "worker_retire"
        && (input.expected === "registered" || input.expected === "enabled" || input.expected === "suspended")
        && input.next === "retired");
    if (!validTransition) throw new Error("worker_governance_action_transition_mismatch");
    const payload = { workerId: input.resourceId, expected: input.expected, next: input.next };
    if (!matchesTransitionPayload(input.payload, payload)) {
      throw new Error("worker_authorization_payload_mismatch");
    }
    await this.executor.transition({
      requestId: input.requestId,
      actorId: input.actorId,
      nonce: input.consumeNonce,
      workerId: input.resourceId,
      expected: input.expected,
      next: input.next,
    });
  }

  async enqueue(input: AeeWorkerGovernanceRequest & {
    action: "worker_task_enqueue";
    task: AeeWorkerTask;
    requestId: string;
    consumeNonce: string;
    maxAttempts?: number;
  }): Promise<unknown> {
    if (input.resourceId !== input.task.id) throw new Error("worker_task_resource_mismatch");
    const maxAttempts = input.maxAttempts ?? 3;
    const payload = { task: input.task, maxAttempts };
    if (JSON.stringify(payload) !== JSON.stringify(input.payload)) {
      throw new Error("worker_authorization_payload_mismatch");
    }
    return this.executor.enqueue({
      requestId: input.requestId,
      actorId: input.actorId,
      nonce: input.consumeNonce,
      task: input.task,
      maxAttempts,
    });
  }
}
