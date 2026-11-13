import { payloadDigest, redact } from "./redact.ts";
import { decision, requireText, type LayerDecision, type LayerRequest } from "./types.ts";

export interface ObservabilityEvent {
  traceId: string;
  action: string;
  actorId: string;
  status: string;
  detail: unknown;
  payloadDigest: string;
}

export class ObservabilityLayer {
  events: ObservabilityEvent[] = [];
  private readonly counters = new Map<string, number>();

  constructor(private readonly maxEvents = 512) {
    if (!Number.isSafeInteger(maxEvents) || maxEvents < 1) throw new Error("observability_max_events_must_be_positive");
  }

  record(request: LayerRequest, status: string, detail: Record<string, unknown>): void {
    this.events.push({
      traceId: request.traceId, action: request.action, actorId: request.actorId,
      status, detail: redact(detail), payloadDigest: payloadDigest(request.payload),
    });
    if (this.events.length > this.maxEvents) this.events.splice(0, this.events.length - this.maxEvents);
    this.increment(`${request.action}:${status}`);
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (request.action !== "observe.emit") return decision("OBSERVABILIDAD", "SKIP", "action_not_handled");
    try {
      const event = requireText(request.payload.event, "observe_event");
      this.increment(event);
      return decision("OBSERVABILIDAD", "OK", "event_recorded", { event, count: this.counters.get(event) ?? 0 });
    } catch (error) {
      return decision("OBSERVABILIDAD", "BLOCKED", errorMessage(error));
    }
  }

  snapshot() {
    return { events: this.events, counters: Object.fromEntries([...this.counters.entries()].sort()), eventCount: this.events.length };
  }

  private increment(key: string): void {
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
