import {
  AEE_WORKER_TEAMS,
  type AeeWorkerTeam,
} from "@axyron/aee-contracts";
import type {
  AeeOutboxEvent,
  AeeOutboxLease,
  PostgresAeeOutbox,
} from "@axyron/db";

export interface AeeWorkerEventContext {
  /** Stable event ID. Handlers must use it as their idempotency key. */
  idempotencyKey: string;
  eventId: string;
  team: AeeWorkerTeam;
  topic: string;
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
  private readonly handlers = new Map<string, AeeWorkerEventHandler>();

  constructor(
    private readonly outbox: PostgresAeeOutbox,
    private readonly options: {
      leaseMs?: number;
      batchSize?: number;
      retryBaseMs?: number;
      retryMaxMs?: number;
      now?: () => Date;
    } = {},
  ) {}

  register(team: AeeWorkerTeam, topic: string, handler: AeeWorkerEventHandler): void {
    if (!(AEE_WORKER_TEAMS as readonly string[]).includes(team)
      || !topic.trim() || typeof handler !== "function") {
      throw new Error("invalid_worker_event_route");
    }
    const key = this.routeKey(team, topic);
    if (this.handlers.has(key)) throw new Error("worker_event_route_already_registered");
    this.handlers.set(key, handler);
  }

  async dispatchOnce(owner: string): Promise<AeeWorkerDispatchSummary> {
    if (!owner.trim()) throw new Error("invalid_dispatch_owner");
    const now = this.options.now?.() ?? new Date();
    const leaseMs = this.options.leaseMs ?? 30_000;
    const batchSize = this.options.batchSize ?? 20;
    const claimed = await this.outbox.claim(owner, now, leaseMs, batchSize);
    const summary: AeeWorkerDispatchSummary = {
      claimed: claimed.length, delivered: 0, retried: 0, unhandled: 0,
    };

    for (const item of claimed) {
      const { event, lease } = item;
      const team = this.isTeam(event.team) ? event.team : null;
      const handler = team ? this.handlers.get(this.routeKey(team, event.topic)) : undefined;
      if (!handler) summary.unhandled += 1;
      try {
        if (!handler || !team) throw new Error("worker_event_route_not_registered");
        await handler(event.payload, {
          idempotencyKey: event.id,
          eventId: event.id,
          team,
          topic: event.topic,
        });
        await this.outbox.acknowledge(lease, this.options.now?.() ?? new Date());
        summary.delivered += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : "worker_event_handler_failed";
        const delay = this.retryDelay(event);
        try {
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
