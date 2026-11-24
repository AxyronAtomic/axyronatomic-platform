import {
  AEE_WORKER_CAPABILITIES,
  type AeeWorkerCapability,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";
import type {
  AeeOutboxEvent,
  PostgresAeeOutbox,
  PostgresAeeWorkerReceipts,
  PostgresAeeWorkerDeliveryCoordinator,
} from "@axyron/db";
import {
  createAeeWorkerMemorySession,
  type AeeWorkerMemorySession,
  type AeeWorkerMemoryStore,
} from "./memory-session.ts";
import { ownPropertyDescriptors } from "./own-descriptors.ts";
import { isWorkerTeam } from "./worker-definition.ts";


const MAX_EVENT_PAYLOAD_BYTES = 256 * 1024;
const MAX_EVENT_PAYLOAD_DEPTH = 16;
const MAX_EVENT_PAYLOAD_NODES = 10_000;

/** Copies event data into bounded JSON-only values before exposing it to a handler. */
function cloneWorkerEventPayload(value: unknown): Readonly<Record<string, unknown>> {
  let nodes = 0;
  let bytes = 0;
  const visit = (input: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > MAX_EVENT_PAYLOAD_NODES || depth > MAX_EVENT_PAYLOAD_DEPTH) {
      throw new Error("invalid_worker_event_payload");
    }
    if (input === null || typeof input === "boolean") {
      bytes += input === null ? 4 : 5;
      return input;
    }
    if (typeof input === "number") {
      if (!Number.isFinite(input)) throw new Error("invalid_worker_event_payload");
      bytes += 16;
      return input;
    }
    if (typeof input === "string") {
      bytes += input.length * 3;
      return input;
    }
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype || Object.getOwnPropertySymbols(input).length) {
        throw new Error("invalid_worker_event_payload");
      }
      const descriptors = ownPropertyDescriptors(input);
      const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_EVENT_PAYLOAD_NODES) {
        throw new Error("invalid_worker_event_payload");
      }
      const keys = Object.keys(descriptors).filter((key) => key !== "length");
      if (keys.length !== length || keys.some((key) => !/^(0|[1-9]\d*)$/.test(key) || Number(key) >= length)) {
        throw new Error("invalid_worker_event_payload");
      }
      const copy: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        const descriptor = descriptors[String(index) as keyof typeof descriptors];
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
          throw new Error("invalid_worker_event_payload");
        }
        copy.push(visit(descriptor.value, depth + 1));
      }
      return copy;
    }
    if (typeof input !== "object" || Object.getPrototypeOf(input) !== Object.prototype) {
      throw new Error("invalid_worker_event_payload");
    }
    if (Object.getOwnPropertySymbols(input).length) throw new Error("invalid_worker_event_payload");
    const ownKeys = Reflect.ownKeys(input);
    if (ownKeys.some((key) => typeof key !== "string")) throw new Error("invalid_worker_event_payload");
    const output: Record<string, unknown> = {};
    for (const key of ownKeys as string[]) {
      if (key === "__proto__" || key === "prototype" || key === "constructor") {
        throw new Error("invalid_worker_event_payload");
      }
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor) || !descriptor.enumerable || !descriptor.configurable && !descriptor.writable) {
        throw new Error("invalid_worker_event_payload");
      }
      bytes += key.length * 3;
      output[key] = visit(descriptor.value, depth + 1);
    }
    return output;
  };
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)
      || Object.getPrototypeOf(value) !== Object.prototype) {
      throw new Error("invalid_worker_event_payload");
    }
    const copy = visit(value, 0) as Record<string, unknown>;
    if (bytes > MAX_EVENT_PAYLOAD_BYTES) throw new Error("invalid_worker_event_payload");
    return copy;
  } catch {
    throw new Error("invalid_worker_event_payload");
  }
}

export interface AeeWorkerEventContext {
  /** Stable event ID. Handlers must use it as their idempotency key. */
  idempotencyKey: string;
  eventId: string;
  team: AeeWorkerTeam;
  topic: string;
  memory?: AeeWorkerMemorySession;
  requiredCapability: AeeWorkerCapability;
}
export type AeeWorkerEventHandler = (
  payload: Readonly<Record<string, unknown>>,
  context: AeeWorkerEventContext,
) => Promise<void>;
export interface AeeWorkerDispatchAuthorizationInput {
  workerId: string;
  event: AeeOutboxEvent;
  team: AeeWorkerTeam;
  requiredCapability: AeeWorkerCapability;
}
export type AeeWorkerDispatchAuthorizer = (
  input: AeeWorkerDispatchAuthorizationInput,
) => Promise<boolean>;


export interface AeeWorkerDispatchSummary {
  claimed: number;
  delivered: number;
  retried: number;
  unhandled: number;
}

/**
 * At-least-once outbox dispatcher. It never executes an unregistered route.
 * Handlers receive the stable event ID and must make their own effects
 * idempotent; a crash after a handler succeeds but before acknowledge can
 * cause redelivery. This component does not enable infrastructure or model
 * publication actions.
 */
export class AeeWorkerEventDispatcher {
  private readonly handlers = new Map<string, {
    handler: AeeWorkerEventHandler;
    workerId: string;
    requiredCapability: AeeWorkerCapability;
  }>();

  constructor(
    private readonly outbox: PostgresAeeOutbox,
    private readonly options: {
      leaseMs?: number;
      batchSize?: number;
      retryBaseMs?: number;
      retryMaxMs?: number;
      now?: () => Date;
    } = {},
    private readonly memoryStore?: AeeWorkerMemoryStore,
    private readonly receipts?: PostgresAeeWorkerReceipts,
    private readonly deliveryCoordinator?: PostgresAeeWorkerDeliveryCoordinator,
    private readonly authorizeDispatch?: AeeWorkerDispatchAuthorizer,
  ) {
    const leaseMs = options.leaseMs ?? 30_000;
    const batchSize = options.batchSize ?? 20;
    const retryBaseMs = options.retryBaseMs ?? 1_000;
    const retryMaxMs = options.retryMaxMs ?? 60_000;
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1 || leaseMs > 86_400_000
      || !Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > 100
      || !Number.isSafeInteger(retryBaseMs) || retryBaseMs < 0
      || !Number.isSafeInteger(retryMaxMs) || retryMaxMs < retryBaseMs) {
      throw new Error("invalid_dispatcher_options");
    }
  }

  /**
   * Identity-free registration is intentionally disabled. Kept as an explicit
   * failure so legacy callers cannot silently create an ungoverned route.
   */
  register(_team: AeeWorkerTeam, _topic: string, _handler: AeeWorkerEventHandler): void {
    throw new Error("worker_identity_required");
  }

  /** Registers a route bound to a worker identity and its capability-scoped memory. */
  registerForWorker(
    workerId: string,
    team: AeeWorkerTeam,
    topic: string,
    requiredCapability: AeeWorkerCapability,
    handler: AeeWorkerEventHandler,
  ): void {
    if (typeof workerId !== "string" || !workerId.trim() || workerId.length > 120) {
      throw new Error("invalid_worker_id");
    }
    if (typeof requiredCapability !== "string"
      || !(AEE_WORKER_CAPABILITIES as readonly string[]).includes(requiredCapability)) {
      throw new Error("worker_route_capability_invalid");
    }
    // Dispatch routes must never grant workers the authority to approve
    // governance requests, even if a caller bypasses the worker catalogue.
    if (requiredCapability === "aee:governance:approve") {
      throw new Error("worker_self_approval_capability_forbidden");
    }
    if (!isWorkerTeam(team)
      || typeof topic !== "string" || !topic.trim() || topic.length > 200
      || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/.test(topic)
      || typeof handler !== "function") {
      throw new Error("invalid_worker_event_route");
    }
    if (!this.memoryStore) throw new Error("worker_memory_store_unavailable");
    if (!this.receipts) throw new Error("worker_receipt_store_unavailable");
    if (!this.deliveryCoordinator) throw new Error("worker_delivery_coordinator_unavailable");
    const key = this.routeKey(team, topic);
    if (this.handlers.has(key)) throw new Error("worker_event_route_already_registered");
    this.handlers.set(key, { handler, workerId, requiredCapability });
  }

  async dispatchOnce(owner: string, at?: Date): Promise<AeeWorkerDispatchSummary> {
    if (typeof owner !== "string" || !owner.trim() || owner.length > 200
      || owner.includes("\u0000")) throw new Error("invalid_dispatch_owner");
    const now = at ?? this.currentTime();
    if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("invalid_dispatch_time");
    const leaseMs = this.options.leaseMs ?? 30_000;
    const batchSize = this.options.batchSize ?? 20;
    const claimed = await this.outbox.claim(owner, now, leaseMs, batchSize);
    const summary: AeeWorkerDispatchSummary = {
      claimed: claimed.length, delivered: 0, retried: 0, unhandled: 0,
    };

    for (const item of claimed) {
      const { event, lease } = item;
      let activeOutboxLease = lease;
      const team = this.isTeam(event.team) ? event.team : null;
      const registration = team ? this.handlers.get(this.routeKey(team, event.topic)) : undefined;
      if (!registration) summary.unhandled += 1;
      let receiptLease: import("@axyron/db").AeeWorkerReceiptLease | undefined;
      let receiptLeaseTrusted = false;
      let leaseRenewalTimer: ReturnType<typeof setInterval> | undefined;
      let leaseRenewalError: unknown;
      let leaseRenewalStopped = false;
      let leaseRenewalInFlight: Promise<void> | undefined;
      const stopLeaseRenewal = () => {
        leaseRenewalStopped = true;
        if (leaseRenewalTimer !== undefined) clearInterval(leaseRenewalTimer);
        leaseRenewalTimer = undefined;
      };
      const awaitLeaseRenewal = async () => {
        const inFlight = leaseRenewalInFlight;
        if (inFlight) await inFlight;
      };
      try {
        if (!registration || !team) throw new Error("worker_event_route_not_registered");
        if (!registration.workerId) throw new Error("worker_identity_required");
        if (!this.memoryStore) throw new Error("worker_memory_store_unavailable");
        if (!this.receipts) throw new Error("worker_receipt_store_unavailable");
        if (!this.deliveryCoordinator) throw new Error("worker_delivery_coordinator_unavailable");
        this.assertOutboxLeaseActive(activeOutboxLease, event.id, owner, this.currentTime());
        const handlerPayload = cloneWorkerEventPayload(event.payload);
        await this.memoryStore.assertWorker(registration.workerId, team);
        await this.memoryStore.assertWorkerCapability(
          registration.workerId, team, registration.requiredCapability,
        );
        if (!this.authorizeDispatch) throw new Error("worker_dispatch_authorizer_unavailable");
        // Authorization receives its own payload snapshot: a custom authorizer
        // cannot mutate the payload that will later reach the registered handler.
        const authorizationEvent: AeeOutboxEvent = {
          ...event,
          payload: cloneWorkerEventPayload(handlerPayload),
        };
        const permitted = await this.authorizeDispatch({
          workerId: registration.workerId,
          event: authorizationEvent,
          team,
          requiredCapability: registration.requiredCapability,
        });
        if (!permitted) throw new Error("worker_dispatch_authorization_denied");
        this.assertOutboxLeaseActive(lease, event.id, owner, this.currentTime());
        const memory = createAeeWorkerMemorySession(this.memoryStore, registration.workerId);
        {
          const receipt = await this.receipts.claim({
            eventId: event.id, workerId: registration.workerId, team, topic: event.topic,
            payload: handlerPayload, owner, now: this.currentTime(),
            leaseMs: this.options.leaseMs ?? 30_000,
          });
          if (receipt.status === "completed") {
            const acknowledgedAt = this.currentTime();
            this.assertOutboxLeaseActive(lease, event.id, owner, acknowledgedAt);
            await this.deliveryCoordinator.acknowledgeCompletedAndAcknowledge(
              { eventId: event.id, workerId: registration.workerId }, lease, acknowledgedAt,
            );
            summary.delivered += 1;
            continue;
          }
          if (receipt.status === "busy") {
            const busyUntil = receipt.expiresAt.getTime();
            const nowMs = this.currentTime().getTime();
            if (!Number.isSafeInteger(busyUntil) || busyUntil <= nowMs) {
              throw new Error("worker_event_receipt_busy");
            }
            const waitForBusyReceipt = busyUntil - nowMs;
            throw new Error(`worker_event_receipt_busy:${waitForBusyReceipt}`);
          }
          receiptLease = receipt.lease;
        }
        if (!receiptLease
          || receiptLease.eventId !== event.id
          || receiptLease.workerId !== registration.workerId
          || receiptLease.owner !== owner
          || !Number.isSafeInteger(receiptLease.fencingToken)
          || receiptLease.fencingToken < 1
          || !(receiptLease.expiresAt instanceof Date)
          || !Number.isFinite(receiptLease.expiresAt.getTime())
          || receiptLease.expiresAt.getTime() <= this.currentTime().getTime()) {
          throw new Error("worker_receipt_lease_invalid_or_expired");
        }
        receiptLeaseTrusted = true;
        this.assertOutboxLeaseActive(lease, event.id, owner, this.currentTime());
        const renewalIntervalMs = Math.max(1_000, Math.floor((this.options.leaseMs ?? 30_000) / 3));
        leaseRenewalTimer = setInterval(() => {
          if (leaseRenewalStopped || leaseRenewalInFlight) return;
          const renewal = (async () => {
            try {
              activeOutboxLease = await this.outbox.renewLease(activeOutboxLease, this.currentTime(), this.options.leaseMs ?? 30_000);
              if (receiptLease) {
                receiptLease = await this.receipts!.renewLease(receiptLease, this.currentTime(), this.options.leaseMs ?? 30_000);
              }
            } catch (error) {
              leaseRenewalError ??= error;
              stopLeaseRenewal();
            }
          })();
          leaseRenewalInFlight = renewal.finally(() => {
            if (leaseRenewalInFlight === renewal) leaseRenewalInFlight = undefined;
          });
        }, renewalIntervalMs);
        await registration.handler(handlerPayload, {
          idempotencyKey: event.id,
          eventId: event.id,
          team,
          topic: event.topic,
          ...(memory ? { memory } : {}),
          requiredCapability: registration.requiredCapability,
        });
        stopLeaseRenewal();
        await awaitLeaseRenewal();
        if (leaseRenewalError) throw leaseRenewalError;
        if (!receiptLease) throw new Error("worker_receipt_lease_missing");
        const completedAt = this.currentTime();
        this.assertOutboxLeaseActive(activeOutboxLease, event.id, owner, completedAt);
        if (!(receiptLease.expiresAt instanceof Date)
          || !Number.isFinite(receiptLease.expiresAt.getTime())
          || receiptLease.expiresAt.getTime() <= completedAt.getTime()) {
          throw new Error("worker_receipt_lease_expired");
        }
        await this.deliveryCoordinator.completeAndAcknowledge(
          receiptLease, activeOutboxLease, {}, completedAt,
        );
        receiptLease = undefined;
        summary.delivered += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "worker_event_handler_failed";
        let delay = this.retryDelay(event);
        try {
          // A failed handler releases only its own fenced receipt; the outbox
          // retry remains responsible for scheduling another delivery.
          const retryAt = this.currentTime();
          if (message.startsWith("worker_event_receipt_busy:")) {
            const busyDelay = Number(message.slice("worker_event_receipt_busy:".length));
            if (Number.isSafeInteger(busyDelay) && busyDelay > delay) delay = busyDelay;
          }
          stopLeaseRenewal();
          await awaitLeaseRenewal();
          let receiptReleaseError: unknown;
          if (receiptLease && receiptLeaseTrusted) {
            try {
              await this.receipts!.release(receiptLease, retryAt);
            } catch (releaseError) {
              receiptReleaseError = releaseError;
            }
          }
          // Receipt cleanup and outbox scheduling are independent recovery
          // actions. A transient receipt-release failure must not strand the
          // outbox lease until its expiry.
          if (message.startsWith("worker_event_receipt_busy:")) {
            await this.outbox.defer(activeOutboxLease, message, retryAt, delay);
          } else {
            await this.outbox.retry(activeOutboxLease, message, retryAt, delay);
          }
          if (receiptReleaseError) throw receiptReleaseError;
          summary.retried += 1;
        } catch (retryError) {
          // Preserve the original delivery failure while surfacing lease/state
          // errors to the caller: silently losing a failed retry is unsafe.
          throw retryError;
        }
      }
    }
    return summary;
  }

  private currentTime(): Date {
    const value = this.options.now?.() ?? new Date();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new Error("invalid_dispatch_time");
    }
    return new Date(value);
  }

  private assertOutboxLeaseActive(
    lease: { id: string; owner: string; fencingToken: number; expiresAt: Date },
    eventId: string,
    owner: string,
    now: Date,
  ): void {
    if (!lease || lease.id !== eventId || lease.owner !== owner
      || !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1
      || !(lease.expiresAt instanceof Date) || !Number.isFinite(lease.expiresAt.getTime())) {
      throw new Error("worker_outbox_lease_invalid_or_expired");
    }
    // Identity is valid here, so report expiration separately. Both paths fail
    // closed; the distinct code lets the dispatcher surface the real cause.
    if (lease.expiresAt.getTime() <= now.getTime()) {
      throw new Error("worker_outbox_lease_expired");
    }
  }

  private isTeam(value: string): value is AeeWorkerTeam {
    return isWorkerTeam(value);
  }

  private routeKey(team: string, topic: string): string {
    return `${team}:\u0000${topic}`;
  }

  private retryDelay(event: AeeOutboxEvent): number {
    const base = this.options.retryBaseMs ?? 1_000;
    const max = this.options.retryMaxMs ?? 60_000;
    if (!Number.isSafeInteger(base) || base < 0 || !Number.isSafeInteger(max) || max < base) {
      throw new Error("invalid_dispatch_retry_policy");
    }
    return Math.min(max, base * (2 ** Math.min(Math.max(event.attempts - 1, 0), 16)));
  }
}
