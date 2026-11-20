import type { AeeWorkerMemoryRecord } from "@axyron/db";

export interface AeeWorkerMemoryStore {
  assertWorker(workerId: string, team: import("@axyron/aee-contracts").AeeWorkerTeam): Promise<void>;
  assertWorkerCapability(
    workerId: string,
    team: import("@axyron/aee-contracts").AeeWorkerTeam,
    capability: import("@axyron/aee-contracts").AeeWorkerCapability,
  ): Promise<void>;
  put(input: { workerId: string; namespace: string; key: string; content: unknown; now?: Date }): Promise<AeeWorkerMemoryRecord>;
  get(input: { workerId: string; namespace: string; key: string }): Promise<AeeWorkerMemoryRecord | null>;
  list(input: { workerId: string; namespace?: string; limit?: number }): Promise<AeeWorkerMemoryRecord[]>;
}
export interface AeeWorkerMemorySession {
  put(input: { namespace: string; key: string; content: unknown; now?: Date }): Promise<AeeWorkerMemoryRecord>;
  get(input: { namespace: string; key: string }): Promise<AeeWorkerMemoryRecord | null>;
  list(input?: { namespace?: string; limit?: number }): Promise<AeeWorkerMemoryRecord[]>;
}

/** Binds memory operations to one worker identity; callers cannot override the actor. */
export function createAeeWorkerMemorySession(
  store: AeeWorkerMemoryStore,
  workerId: string,
): AeeWorkerMemorySession {
  if (!workerId.trim()) throw new Error("invalid_worker_id");
  return {
    put: (input) => store.put({ ...input, workerId }),
    get: (input) => store.get({ ...input, workerId }),
    list: (input = {}) => store.list({ ...input, workerId }),
  };
}
