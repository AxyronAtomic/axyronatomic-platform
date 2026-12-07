import { randomUUID } from "node:crypto";
import { getPg, isPostgresRuntime, state } from "./state.ts";
import { parseJson } from "./compute-models.ts";

export const COMPUTE_ARTIFACT_STATUSES = new Set(["pending_review", "verified", "rejected", "revoked"]);
export const COMPUTE_ARTIFACT_SHA256 = /^[a-f0-9]{64}$/;
export const COMPUTE_ARTIFACT_STORAGE_KEY = /^[A-Za-z0-9._:/+=@-]{1,512}$/;

export type ComputeArtifactError =
  | "not_found"
  | "model_not_found"
  | "artifact_mismatch"
  | "not_pending"
  | "not_verified"
  | "conflict"
  | "unavailable";

export interface ComputeArtifactView {
  id: string;
  modelId: string;
  artifactSha256: string;
  sizeBytes: number;
  storageKey: string;
  status: string;
  verifiedByUserId: string | null;
  verifiedAtMs: number | null;
  rejectionReason: string | null;
  metadata: Record<string, unknown>;
  createdByUserId: string | null;
  createdAtMs: number;
  updatedAtMs: number;
}

function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function mapComputeArtifactRow(row: any): ComputeArtifactView {
  return {
    id: String(row.id),
    modelId: String(row.model_id ?? row.modelId),
    artifactSha256: String(row.artifact_sha256 ?? row.artifactSha256),
    sizeBytes: Number(row.size_bytes ?? row.sizeBytes),
    storageKey: String(row.storage_key ?? row.storageKey),
    status: String(row.status),
    verifiedByUserId: row.verified_by_user_id ?? row.verifiedByUserId ?? null,
    verifiedAtMs: numberOrNull(row.verified_at_ms ?? row.verifiedAtMs),
    rejectionReason: row.rejection_reason ?? row.rejectionReason ?? null,
    metadata: parseJson<Record<string, unknown>>(row.metadata_json ?? row.metadataJson, {}),
    createdByUserId: row.created_by_user_id ?? row.createdByUserId ?? null,
    createdAtMs: Number(row.created_at_ms ?? row.createdAtMs),
    updatedAtMs: Number(row.updated_at_ms ?? row.updatedAtMs),
  };
}

async function loadArtifactRow(id: string): Promise<any | null> {
  return isPostgresRuntime()
    ? (await getPg().query("SELECT * FROM compute_artifacts WHERE id=$1 LIMIT 1", [id])).rows[0] ?? null
    : state.sqlite.prepare("SELECT * FROM compute_artifacts WHERE id=? LIMIT 1").get(id) ?? null;
}

export async function getComputeArtifact(id: string): Promise<ComputeArtifactView | null> {
  const row = await loadArtifactRow(id);
  return row ? mapComputeArtifactRow(row) : null;
}

export async function listComputeArtifacts(input: { modelId?: string | null; status?: string | null; limit: number }): Promise<ComputeArtifactView[]> {
  const limit = Math.min(200, Math.max(1, Math.floor(input.limit)));
  if (isPostgresRuntime()) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (input.modelId) {
      params.push(input.modelId);
      where.push(`model_id = $${params.length}`);
    }
    if (input.status) {
      params.push(input.status);
      where.push(`status = $${params.length}`);
    }
    params.push(limit);
    const rows = await getPg().query(
      `SELECT * FROM compute_artifacts ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
       ORDER BY updated_at_ms DESC LIMIT $${params.length}`,
      params,
    );
    return rows.rows.map(mapComputeArtifactRow);
  }
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (input.modelId) {
    clauses.push("model_id = ?");
    params.push(input.modelId);
  }
  if (input.status) {
    clauses.push("status = ?");
    params.push(input.status);
  }
  params.push(limit);
  const rows = state.sqlite.prepare(
    `SELECT * FROM compute_artifacts ${clauses.length ? `WHERE ${clauses.join(" AND ")}` : ""}
     ORDER BY updated_at_ms DESC LIMIT ?`,
  ).all(...params) as any[];
  return rows.map(mapComputeArtifactRow);
}

export async function createComputeArtifact(input: {
  modelId: string;
  artifactSha256: string;
  sizeBytes: number;
  storageKey: string;
  metadata?: Record<string, unknown> | null;
  actorUserId: string;
}): Promise<{ ok: true; artifact: ComputeArtifactView; idempotent: boolean } | { ok: false; error: ComputeArtifactError }> {
  const sha = input.artifactSha256.trim().toLowerCase();
  if (!COMPUTE_ARTIFACT_SHA256.test(sha)) return { ok: false, error: "artifact_mismatch" };
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0) return { ok: false, error: "artifact_mismatch" };
  const storageKey = input.storageKey.trim();
  if (!COMPUTE_ARTIFACT_STORAGE_KEY.test(storageKey)) return { ok: false, error: "artifact_mismatch" };
  const metadata = input.metadata ?? {};
  if (Buffer.byteLength(JSON.stringify(metadata), "utf8") > 8_192) return { ok: false, error: "artifact_mismatch" };

  let model: any;
  try {
    model = isPostgresRuntime()
      ? (await getPg().query("SELECT id,artifact_sha256,size_bytes,status FROM compute_models WHERE id=$1 LIMIT 1", [input.modelId])).rows[0]
      : state.sqlite.prepare("SELECT id,artifact_sha256,size_bytes,status FROM compute_models WHERE id=? LIMIT 1").get(input.modelId) as any;
  } catch {
    return { ok: false, error: "unavailable" };
  }
  if (!model) return { ok: false, error: "model_not_found" };
  // A manifest must match the identity declared on the model. Without a
  // declared SHA-256 there is nothing to bind the artifact to, so fail closed.
  if (!model.artifact_sha256 || String(model.artifact_sha256) !== sha) return { ok: false, error: "artifact_mismatch" };
  if (model.size_bytes != null && Number(model.size_bytes) !== input.sizeBytes) return { ok: false, error: "artifact_mismatch" };

  const existing = isPostgresRuntime()
    ? (await getPg().query("SELECT * FROM compute_artifacts WHERE model_id=$1 AND artifact_sha256=$2 LIMIT 1", [input.modelId, sha])).rows[0]
    : state.sqlite.prepare("SELECT * FROM compute_artifacts WHERE model_id=? AND artifact_sha256=? LIMIT 1").get(input.modelId, sha) as any;
  if (existing) return { ok: true, artifact: mapComputeArtifactRow(existing), idempotent: true };

  const id = randomUUID();
  const now = Date.now();
  try {
    if (isPostgresRuntime()) {
      await getPg().query(
        `INSERT INTO compute_artifacts
         (id,model_id,artifact_sha256,size_bytes,storage_key,status,metadata_json,created_by_user_id,created_at_ms,updated_at_ms)
         VALUES($1,$2,$3,$4,$5,'pending_review',$6::jsonb,$7,$8,$8)
         ON CONFLICT(model_id,artifact_sha256) DO NOTHING`,
        [id, input.modelId, sha, input.sizeBytes, storageKey, JSON.stringify(metadata), input.actorUserId, now],
      );
    } else {
      state.sqlite.prepare(
        `INSERT INTO compute_artifacts
         (id,model_id,artifact_sha256,size_bytes,storage_key,status,metadata_json,created_by_user_id,created_at_ms,updated_at_ms)
         VALUES(?,?,?,?,?,'pending_review',?,?,?,?)`,
      ).run(id, input.modelId, sha, input.sizeBytes, storageKey, JSON.stringify(metadata), input.actorUserId, now, now);
    }
  } catch (error: any) {
    if (error?.code === "23505" || /UNIQUE constraint failed/.test(String(error?.message))) {
      const concurrent = isPostgresRuntime()
        ? (await getPg().query("SELECT * FROM compute_artifacts WHERE model_id=$1 AND artifact_sha256=$2 LIMIT 1", [input.modelId, sha])).rows[0]
        : state.sqlite.prepare("SELECT * FROM compute_artifacts WHERE model_id=? AND artifact_sha256=? LIMIT 1").get(input.modelId, sha) as any;
      if (concurrent) return { ok: true, artifact: mapComputeArtifactRow(concurrent), idempotent: true };
      return { ok: false, error: "conflict" };
    }
    return { ok: false, error: "unavailable" };
  }

  const created = await loadArtifactRow(id);
  return created
    ? { ok: true, artifact: mapComputeArtifactRow(created), idempotent: false }
    : { ok: false, error: "unavailable" };
}

export async function verifyComputeArtifact(input: {
  artifactId: string;
  actorUserId: string;
}): Promise<{ ok: true; artifact: ComputeArtifactView; idempotent: boolean } | { ok: false; error: ComputeArtifactError }> {
  const now = Date.now();
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query(
          `SELECT a.*, m.artifact_sha256 AS model_artifact_sha256, m.size_bytes AS model_size_bytes
           FROM compute_artifacts a JOIN compute_models m ON m.id = a.model_id
           WHERE a.id=$1 FOR UPDATE OF a`,
          [input.artifactId],
        );
        const row = selected.rows[0];
        if (!row) {
          await client.query("COMMIT");
          return { ok: false, error: "not_found" };
        }
        if (row.status === "verified") {
          await client.query("COMMIT");
          return { ok: true, artifact: mapComputeArtifactRow(row), idempotent: true };
        }
        if (row.status !== "pending_review") {
          await client.query("COMMIT");
          return { ok: false, error: "not_pending" };
        }
        if (String(row.model_artifact_sha256 || "") !== String(row.artifact_sha256) ||
            (row.model_size_bytes != null && Number(row.model_size_bytes) !== Number(row.size_bytes))) {
          await client.query("COMMIT");
          return { ok: false, error: "artifact_mismatch" };
        }
        await client.query(
          "UPDATE compute_artifacts SET status='verified',verified_by_user_id=$1,verified_at_ms=$2,rejection_reason=NULL,updated_at_ms=$2 WHERE id=$3",
          [input.actorUserId, now, input.artifactId],
        );
        const updated = await client.query("SELECT * FROM compute_artifacts WHERE id=$1", [input.artifactId]);
        await client.query("COMMIT");
        return { ok: true, artifact: mapComputeArtifactRow(updated.rows[0]), idempotent: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const row = state.sqlite.prepare(
        `SELECT a.*, m.artifact_sha256 AS model_artifact_sha256, m.size_bytes AS model_size_bytes
         FROM compute_artifacts a JOIN compute_models m ON m.id = a.model_id
         WHERE a.id=?`,
      ).get(input.artifactId) as any;
      if (!row) return { ok: false as const, error: "not_found" as ComputeArtifactError };
      if (row.status === "verified") return { ok: true as const, artifact: mapComputeArtifactRow(row), idempotent: true };
      if (row.status !== "pending_review") return { ok: false as const, error: "not_pending" as ComputeArtifactError };
      if (String(row.model_artifact_sha256 || "") !== String(row.artifact_sha256) ||
          (row.model_size_bytes != null && Number(row.model_size_bytes) !== Number(row.size_bytes))) {
        return { ok: false as const, error: "artifact_mismatch" as ComputeArtifactError };
      }
      state.sqlite.prepare(
        "UPDATE compute_artifacts SET status='verified',verified_by_user_id=?,verified_at_ms=?,rejection_reason=NULL,updated_at_ms=? WHERE id=?",
      ).run(input.actorUserId, now, now, input.artifactId);
      const updated = state.sqlite.prepare("SELECT * FROM compute_artifacts WHERE id=?").get(input.artifactId) as any;
      return { ok: true as const, artifact: mapComputeArtifactRow(updated), idempotent: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}

export async function revokeComputeArtifact(input: {
  artifactId: string;
  actorUserId: string;
  reason?: string | null;
}): Promise<{ ok: true; artifact: ComputeArtifactView; idempotent: boolean } | { ok: false; error: ComputeArtifactError }> {
  const now = Date.now();
  const reason = (input.reason?.trim() || "revoked_by_admin").slice(0, 500);
  try {
    if (isPostgresRuntime()) {
      const client = await getPg().connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT * FROM compute_artifacts WHERE id=$1 FOR UPDATE", [input.artifactId]);
        const row = selected.rows[0];
        if (!row) {
          await client.query("COMMIT");
          return { ok: false, error: "not_found" };
        }
        if (row.status === "revoked") {
          await client.query("COMMIT");
          return { ok: true, artifact: mapComputeArtifactRow(row), idempotent: true };
        }
        if (row.status !== "verified") {
          await client.query("COMMIT");
          return { ok: false, error: "not_verified" };
        }
        await client.query(
          "UPDATE compute_artifacts SET status='revoked',rejection_reason=$1,updated_at_ms=$2 WHERE id=$3",
          [reason, now, input.artifactId],
        );
        const updated = await client.query("SELECT * FROM compute_artifacts WHERE id=$1", [input.artifactId]);
        await client.query("COMMIT");
        return { ok: true, artifact: mapComputeArtifactRow(updated.rows[0]), idempotent: false };
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    }
    return state.sqlite.transaction(() => {
      const row = state.sqlite.prepare("SELECT * FROM compute_artifacts WHERE id=?").get(input.artifactId) as any;
      if (!row) return { ok: false as const, error: "not_found" as ComputeArtifactError };
      if (row.status === "revoked") return { ok: true as const, artifact: mapComputeArtifactRow(row), idempotent: true };
      if (row.status !== "verified") return { ok: false as const, error: "not_verified" as ComputeArtifactError };
      state.sqlite.prepare(
        "UPDATE compute_artifacts SET status='revoked',rejection_reason=?,updated_at_ms=? WHERE id=?",
      ).run(reason, now, input.artifactId);
      const updated = state.sqlite.prepare("SELECT * FROM compute_artifacts WHERE id=?").get(input.artifactId) as any;
      return { ok: true as const, artifact: mapComputeArtifactRow(updated), idempotent: false };
    }).immediate();
  } catch {
    return { ok: false, error: "unavailable" };
  }
}
