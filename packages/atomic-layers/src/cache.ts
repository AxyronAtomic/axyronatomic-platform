import { payloadDigest } from "./redact.ts";
import { decision, type LayerDecision, type LayerRequest } from "./types.ts";

const CACHEABLE = new Set(["rag.query", "route.task"]);

interface Entry { value: unknown; expiresAt: number }

export class CacheLayer {
  private readonly entries = new Map<string, Entry>();
  hits = 0;
  misses = 0;
  stores = 0;

  constructor(
    private readonly ttlSeconds = 60,
    private readonly maxEntries = 256,
    private readonly clock: () => number = () => Date.now(),
  ) {
    if (!(ttlSeconds > 0) || !Number.isSafeInteger(maxEntries) || maxEntries < 1) throw new Error("cache_limits_invalid");
  }

  private key(request: LayerRequest): string {
    const action = typeof request.payload.action === "string" ? request.payload.action : request.action;
    if (!CACHEABLE.has(action)) throw new Error("action_not_cacheable");
    const material = action === "rag.query"
      ? { action, query: request.payload.query, top_k: request.payload.top_k }
      : { action, task: request.payload.task, target: request.payload.target };
    return payloadDigest(material);
  }

  get(request: LayerRequest): LayerDecision {
    try {
      const key = this.key(request);
      const entry = this.entries.get(key);
      if (!entry || entry.expiresAt <= this.clock()) {
        this.entries.delete(key);
        this.misses += 1;
        return decision("CACHE", "OK", "cache_miss", { key, hit: false, hits: this.hits, misses: this.misses });
      }
      this.hits += 1;
      return decision("CACHE", "OK", "cache_hit", { key, hit: true, value: entry.value, hits: this.hits });
    } catch (error) {
      return decision("CACHE", "BLOCKED", errorMessage(error));
    }
  }

  put(request: LayerRequest): LayerDecision {
    try {
      const key = this.key(request);
      if (request.payload.value === undefined) throw new Error("cache_value_required");
      if (this.entries.size >= this.maxEntries) {
        const oldest = [...this.entries.entries()].sort((a, b) => a[1].expiresAt - b[1].expiresAt)[0];
        if (oldest) this.entries.delete(oldest[0]);
      }
      this.entries.set(key, { value: request.payload.value, expiresAt: this.clock() + this.ttlSeconds * 1000 });
      this.stores += 1;
      return decision("CACHE", "OK", "cache_stored", { key, stores: this.stores, ttlSeconds: this.ttlSeconds });
    } catch (error) {
      return decision("CACHE", "BLOCKED", errorMessage(error));
    }
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (request.action === "cache.get") return this.get(request);
    if (request.action === "cache.put") return this.put(request);
    return decision("CACHE", "SKIP", "action_not_handled");
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
