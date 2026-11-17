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


function canonicalAuthorizationJson(value: unknown): string | null {
  const ancestors = new Set<object>();
  let nodes = 0;
  const normalize = (entry: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > 10_000 || depth > 16) throw new Error("invalid_authorization_payload");
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw new Error("invalid_authorization_payload");
      return Object.is(entry, -0) ? 0 : entry;
    }
    if (typeof entry !== "object") throw new Error("invalid_authorization_payload");
    if (ancestors.has(entry)) throw new Error("invalid_authorization_payload");
    ancestors.add(entry);
    try {
      if (entry instanceof Date) {
        if (Object.getPrototypeOf(entry) !== Date.prototype || !Number.isFinite(entry.getTime())) throw new Error("invalid_authorization_payload");
        return entry.toISOString();
      }
      if (Array.isArray(entry)) {
        if (Object.getPrototypeOf(entry) !== Array.prototype || Object.getOwnPropertySymbols(entry).length) throw new Error("invalid_authorization_payload");
        const descriptors = Object.getOwnPropertyDescriptors(entry);
        const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
        if (!Number.isSafeInteger(length) || length < 0 || length > 10_000 || Object.keys(descriptors).length !== length + 1) throw new Error("invalid_authorization_payload");
        const result: unknown[] = [];
        for (let index = 0; index < length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("invalid_authorization_payload");
          result.push(normalize(descriptor.value, depth + 1));
        }
        return result;
      }
      const prototype = Object.getPrototypeOf(entry);
      if (prototype !== Object.prototype && prototype !== null) throw new Error("invalid_authorization_payload");
      if (Object.getOwnPropertySymbols(entry).length) throw new Error("invalid_authorization_payload");
      const descriptors = Object.getOwnPropertyDescriptors(entry);
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(descriptors).sort()) {
        const descriptor = descriptors[key];
        if (["__proto__", "prototype", "constructor"].includes(key) || !descriptor.enumerable || !("value" in descriptor)) throw new Error("invalid_authorization_payload");
        Object.defineProperty(result, key, { value: normalize(descriptor.value, depth + 1), enumerable: true, configurable: true, writable: true });
      }
      return result;
    } finally { ancestors.delete(entry); }
  };
  try {
    const canonical = JSON.stringify(normalize(value, 0));
    return new TextEncoder().encode(canonical).byteLength <= 256 * 1024 ? canonical : null;
  } catch { return null; }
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
    const expectedPayload = canonicalAuthorizationJson(payload);
    const suppliedPayload = canonicalAuthorizationJson(input.payload);
    if (expectedPayload === null || suppliedPayload === null || expectedPayload !== suppliedPayload) {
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
