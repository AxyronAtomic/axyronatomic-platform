import {
  AEE_WORKER_CAPABILITIES,
  AEE_WORKER_TEAMS,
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
    if (!Number.isSafeInteger(leaseMs) || leaseMs < 1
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
    if (!workerId.trim()) throw new Error("invalid_worker_id");
    if (typeof requiredCapability !== "string"
      || !(AEE_WORKER_CAPABILITIES as readonly string[]).includes(requiredCapability)) {
      throw new Error("worker_route_capability_invalid");
    }
    if (!this.memoryStore) throw new Error("worker_memory_store_unavailable");
    if (!this.receipts) throw new Error("worker_receipt_store_unavailable");
    if (!this.deliveryCoordinator) throw new Error("worker_delivery_coordinator_unavailable");
    if (!(AEE_WORKER_TEAMS as readonly string[]).includes(team)
      || !topic.trim() || typeof handler !== "function") {
      throw new Error("invalid_worker_event_route");
    }
    const key = this.routeKey(team, topic);
    if (this.handlers.has(key)) throw new Error("worker_event_route_already_registered");
    this.handlers.set(key, { handler, workerId, requiredCapability });
  }

  async dispatchOnce(owner: string, at?: Date): Promise<AeeWorkerDispatchSummary> {
    if (!owner.trim()) throw new Error("invalid_dispatch_owner");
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
      const team = this.isTeam(event.team) ? event.team : null;
      const registration = team ? this.handlers.get(this.routeKey(team, event.topic)) : undefined;
      if (!registration) summary.unhandled += 1;
      let receiptLease: import("@axyron/db").AeeWorkerReceiptLease | undefined;
      try {
        if (!registration || !team) throw new Error("worker_event_route_not_registered");
        if (!registration.workerId) throw new Error("worker_identity_required");
        if (!this.memoryStore) throw new Error("worker_memory_store_unavailable");
        if (!this.receipts) throw new Error("worker_receipt_store_unavailable");
        if (!this.deliveryCoordinator) throw new Error("worker_delivery_coordinator_unavailable");
        await this.memoryStore.assertWorkerCapability(
          registration.workerId, team, registration.requiredCapability,
        );
        if (!this.authorizeDispatch) throw new Error("worker_dispatch_authorizer_unavailable");
        const permitted = await this.authorizeDispatch({
          workerId: registration.workerId,
          event,
          team,
          requiredCapability: registration.requiredCapability,
        });
        if (!permitted) throw new Error("worker_dispatch_authorization_denied");
        const memory = createAeeWorkerMemorySession(this.memoryStore, registration.workerId);
        {
          const receipt = await this.receipts.claim({
            eventId: event.id, workerId: registration.workerId, team, topic: event.topic,
            payload: event.payload, owner, now,
            leaseMs: this.options.leaseMs ?? 30_000,
          });
          if (receipt.status === "completed") {
            const acknowledgedAt = this.currentTime();
            this.assertOutboxLeaseActive(lease, acknowledgedAt);
            await this.deliveryCoordinator.acknowledgeCompletedAndAcknowledge(
              { eventId: event.id, workerId: registration.workerId }, lease, acknowledgedAt,
            );
            summary.delivered += 1;
            continue;
          }
          if (receipt.status === "busy") throw new Error("worker_event_receipt_busy");
          receiptLease = receipt.lease;
        }
        await registration.handler(event.payload, {
          idempotencyKey: event.id,
          eventId: event.id,
          team,
          topic: event.topic,
          ...(memory ? { memory } : {}),
          requiredCapability: registration.requiredCapability,
        });
        if (!receiptLease) throw new Error("worker_receipt_lease_missing");
        const completedAt = this.currentTime();
        this.assertOutboxLeaseActive(lease, completedAt);
        if (receiptLease.expiresAt.getTime() <= completedAt.getTime()) {
          throw new Error("worker_receipt_lease_expired");
        }
        await this.deliveryCoordinator.completeAndAcknowledge(
          receiptLease, lease, {}, completedAt,
        );
        receiptLease = undefined;
        summary.delivered += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "worker_event_handler_failed";
        const delay = this.retryDelay(event);
        try {
          // A failed handler releases only its own fenced receipt; the outbox
          // retry remains responsible for scheduling another delivery.
          const retryAt = this.currentTime();
          if (receiptLease) await this.receipts!.release(receiptLease, retryAt);
          await this.outbox.retry(lease, message, retryAt, delay);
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

  private assertOutboxLeaseActive(lease: { expiresAt: Date }, now: Date): void {
    if (!(lease.expiresAt instanceof Date) || !Number.isFinite(lease.expiresAt.getTime())
      || lease.expiresAt.getTime() <= now.getTime()) {
      throw new Error("worker_outbox_lease_expired");
    }
  }

  private isTeam(value: string): value is AeeWorkerTeam {
    return (AEE_WORKER_TEAMS as readonly string[]).includes(value);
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
