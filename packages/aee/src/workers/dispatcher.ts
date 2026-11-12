import {
  AEE_WORKER_TEAMS,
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
}
export type AeeWorkerEventHandler = (
  payload: Readonly<Record<string, unknown>>,
  context: AeeWorkerEventContext,
) => Promise<void>;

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
  private readonly handlers = new Map<string, { handler: AeeWorkerEventHandler; workerId?: string }>();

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

  register(team: AeeWorkerTeam, topic: string, handler: AeeWorkerEventHandler): void {
    if (!(AEE_WORKER_TEAMS as readonly string[]).includes(team)
      || !topic.trim() || typeof handler !== "function") {
      throw new Error("invalid_worker_event_route");
    }
    const key = this.routeKey(team, topic);
    if (this.handlers.has(key)) throw new Error("worker_event_route_already_registered");
    this.handlers.set(key, { handler });
  }

  /** Registers a route bound to a worker identity and its capability-scoped memory. */
  registerForWorker(
    workerId: string,
    team: AeeWorkerTeam,
    topic: string,
    handler: AeeWorkerEventHandler,
  ): void {
    if (!workerId.trim() || !this.memoryStore) throw new Error("worker_memory_store_unavailable");
    if (!(AEE_WORKER_TEAMS as readonly string[]).includes(team)
      || !topic.trim() || typeof handler !== "function") {
      throw new Error("invalid_worker_event_route");
    }
    const key = this.routeKey(team, topic);
    if (this.handlers.has(key)) throw new Error("worker_event_route_already_registered");
    this.handlers.set(key, { handler, workerId });
  }

  async dispatchOnce(owner: string): Promise<AeeWorkerDispatchSummary> {
    if (!owner.trim()) throw new Error("invalid_dispatch_owner");
    const now = this.options.now?.() ?? new Date();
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
        if (registration.workerId && !this.receipts) throw new Error("worker_receipt_store_unavailable");
        if (registration.workerId && !this.deliveryCoordinator) throw new Error("worker_delivery_coordinator_unavailable");
        if (registration.workerId) await this.memoryStore!.assertWorker(registration.workerId, team);
        const memory = registration.workerId
          ? createAeeWorkerMemorySession(this.memoryStore!, registration.workerId)
          : undefined;
        if (registration.workerId && this.receipts) {
          const receipt = await this.receipts.claim({
            eventId: event.id, workerId: registration.workerId, team, topic: event.topic,
            payload: event.payload, owner, now: this.options.now?.() ?? new Date(),
            leaseMs: this.options.leaseMs ?? 30_000,
          });
          if (receipt.status === "completed") {
            await this.outbox.acknowledge(lease, this.options.now?.() ?? new Date());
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
        });
        if (receiptLease) {
          await this.deliveryCoordinator!.completeAndAcknowledge(
            receiptLease, lease, {}, this.options.now?.() ?? new Date(),
          );
          receiptLease = undefined;
        } else {
          await this.outbox.acknowledge(lease, this.options.now?.() ?? new Date());
        }
        summary.delivered += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "worker_event_handler_failed";
        const delay = this.retryDelay(event);
        try {
          // A failed handler releases only its own fenced receipt; the outbox
          // retry remains responsible for scheduling another delivery.
          if (receiptLease) await this.receipts!.release(receiptLease, this.options.now?.() ?? new Date());
          await this.outbox.retry(lease, message, this.options.now?.() ?? new Date(), delay);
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
