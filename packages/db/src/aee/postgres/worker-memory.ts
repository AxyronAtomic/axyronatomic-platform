import { createHash, randomUUID } from "node:crypto";
import type { Pool } from "pg";
import type { AeeWorkerCapability, AeeWorkerTeam } from "@axyron/aee-contracts";

type Row = Record<string, unknown>;
export interface AeeWorkerMemoryRecord {
  id: string;
  team: AeeWorkerTeam;
  ownerWorkerId: string;
  namespace: string;
  key: string;
  version: number;
  parentId: string | null;
  content: unknown;
  contentHash: string;
  createdAt: Date;
}
function parseJson(value: unknown): unknown {
  return typeof value === "string" ? JSON.parse(value) : value;
}
function map(row: Row): AeeWorkerMemoryRecord {
  return {
    id: String(row.id), team: String(row.team) as AeeWorkerTeam,
    ownerWorkerId: String(row.owner_worker_id), namespace: String(row.namespace),
    key: String(row.memory_key), version: Number(row.version),
    parentId: row.parent_id == null ? null : String(row.parent_id),
    content: parseJson(row.content_json), contentHash: String(row.content_hash),
    createdAt: new Date(Number(row.created_at_ms)),
  };
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value);
    if (encoded === undefined) throw new Error("invalid_worker_memory_content");
    return encoded;
  }
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}
function encode(value: unknown): { json: string; hash: string } {
  const json = stableJson(value);
  return { json, hash: createHash("sha256").update(json).digest("hex") };
}

/** Team-scoped, append-only worker memory with capability checks and hash verification. */
export function createPostgresAeeWorkerMemory(pool: Pool) {
  async function authorize(workerId: string, capability: AeeWorkerCapability, team?: AeeWorkerTeam) {
    if (!workerId.trim()) throw new Error("invalid_worker_id");
    const result = await pool.query(
      "SELECT team,status,definition_json FROM aee_workers WHERE id=$1",
      [workerId],
    );
    const row = result.rows[0] as Row | undefined;
    if (!row || row.status !== "enabled") throw new Error("worker_not_enabled");
    if (team && row.team !== team) throw new Error("worker_team_mismatch");
    const definition = parseJson(row.definition_json) as {
      capabilities?: unknown; team?: unknown;
    };
    if (!Array.isArray(definition.capabilities) || !definition.capabilities.includes(capability)) {
      throw new Error("worker_memory_capability_denied");
    }
    return String(row.team) as AeeWorkerTeam;
  }

  return {
    async assertWorker(workerId: string, team: AeeWorkerTeam): Promise<void> {
      await authorize(workerId, "aee:read", team);
    },
    async assertWorkerCapability(
      workerId: string,
      team: AeeWorkerTeam,
      capability: AeeWorkerCapability,
    ): Promise<void> {
      await authorize(workerId, capability, team);
    },
    async put(input: {
      workerId: string; namespace: string; key: string; content: unknown; now?: Date;
    }): Promise<AeeWorkerMemoryRecord> {
      const team = await authorize(input.workerId, "aee:memory:write");
      const prefix = `${team}/`;
      if (!input.namespace.startsWith(prefix) || input.namespace.length <= prefix.length
        || !input.key.trim()) throw new Error("worker_memory_namespace_denied");
      const now = input.now ?? new Date();
      const nowMs = now.getTime();
      if (!Number.isSafeInteger(nowMs)) throw new Error("invalid_worker_memory_time");
      const encoded = encode(input.content);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtext($1),hashtext($2))",
          [input.namespace, input.key],
        );
        const previous = await client.query(
          "SELECT id,version FROM aee_worker_memory WHERE team=$1 AND namespace=$2 AND memory_key=$3 ORDER BY version DESC LIMIT 1 FOR UPDATE",
          [team, input.namespace, input.key],
        );
        const prev = previous.rows[0] as Row | undefined;
        const version = prev ? Number(prev.version) + 1 : 1;
        const id = randomUUID();
        const inserted = await client.query(
          `INSERT INTO aee_worker_memory
            (id,team,owner_worker_id,namespace,memory_key,version,parent_id,content_json,content_hash,created_at_ms)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10) RETURNING *`,
          [id, team, input.workerId, input.namespace, input.key, version,
            prev ? String(prev.id) : null, encoded.json, encoded.hash, nowMs],
        );
        await client.query("COMMIT");
        return map(inserted.rows[0] as Row);
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally { client.release(); }
    },

    async get(input: {
      workerId: string; namespace: string; key: string;
    }): Promise<AeeWorkerMemoryRecord | null> {
      const team = await authorize(input.workerId, "aee:memory:read");
      if (!input.namespace.startsWith(`${team}/`)) throw new Error("worker_memory_namespace_denied");
      const result = await pool.query(
        "SELECT * FROM aee_worker_memory WHERE team=$1 AND namespace=$2 AND memory_key=$3 ORDER BY version DESC LIMIT 1",
        [team, input.namespace, input.key],
      );
      if (!result.rows[0]) return null;
      const record = map(result.rows[0] as Row);
      const actual = encode(record.content).hash;
      if (actual !== record.contentHash) throw new Error("worker_memory_integrity_mismatch");
      return record;
    },

    async list(input: {
      workerId: string; namespace?: string; limit?: number;
    }): Promise<AeeWorkerMemoryRecord[]> {
      const team = await authorize(input.workerId, "aee:memory:read");
      const limit = input.limit ?? 50;
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new Error("invalid_worker_memory_limit");
      if (input.namespace && !input.namespace.startsWith(`${team}/`)) {
        throw new Error("worker_memory_namespace_denied");
      }
      const result = input.namespace
        ? await pool.query(
          `SELECT DISTINCT ON (memory_key) * FROM aee_worker_memory
           WHERE team=$1 AND namespace=$2 ORDER BY memory_key,version DESC LIMIT $3`,
          [team, input.namespace, limit],
        )
        : await pool.query(
          `SELECT DISTINCT ON (namespace,memory_key) * FROM aee_worker_memory
           WHERE team=$1 ORDER BY namespace,memory_key,version DESC LIMIT $2`,
          [team, limit],
        );
      return (result.rows as Row[]).map((row) => {
        const record = map(row);
        if (encode(record.content).hash !== record.contentHash) {
          throw new Error("worker_memory_integrity_mismatch");
        }
        return record;
      });
    },
  };
}
