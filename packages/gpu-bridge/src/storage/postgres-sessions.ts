import type { TransferSession, TransferSessionRepository } from "./transfers.ts";

/** Minimal pg-compatible query surface; avoids coupling the bridge to a specific Pool implementation. */
export interface TransferSqlExecutor {
  query<T = Record<string, unknown>>(
    sql: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount?: number | null }>;
}

type TransferRow = {
  id: string; worker_id: string; job_id: string; object_key: string; upload_id: string;
  total_bytes: string | number; expected_sha256: string; part_size_bytes: string | number;
  parts_json: TransferSession["parts"] | string; status: TransferSession["status"]; operation: "complete" | "cleanup" | null; operation_owner: string | null; operation_expires_at: Date | string | null;
  created_at: Date | string; updated_at: Date | string; expires_at: Date | string;
};
const iso = (value: Date | string) => new Date(value).toISOString();
function decode(row: TransferRow): TransferSession {
  const parts = typeof row.parts_json === "string" ? JSON.parse(row.parts_json) : row.parts_json;
  if (!Array.isArray(parts)) throw new Error("transfer_session_parts_invalid");
  return {
    id: row.id, workerId: row.worker_id, jobId: row.job_id, objectKey: row.object_key,
    uploadId: row.upload_id, totalBytes: Number(row.total_bytes), expectedSha256: row.expected_sha256,
    partSizeBytes: Number(row.part_size_bytes), parts, status: row.status,
    createdAt: iso(row.created_at), updatedAt: iso(row.updated_at), expiresAt: iso(row.expires_at),
    ...(row.operation ? { operation: row.operation, operationOwner: row.operation_owner ?? undefined, operationExpiresAt: row.operation_expires_at ? iso(row.operation_expires_at) : undefined } : {}),
  };
}
const COLUMNS = `id, worker_id, job_id, object_key, upload_id, total_bytes, expected_sha256,
  part_size_bytes, parts_json, status, operation, operation_owner, operation_expires_at, created_at, updated_at, expires_at`;

/**
 * Durable PostgreSQL repository for resumable object transfers.
 * The schema is provisioned by packages/db/migrations/sql/0005_object_storage_transfers.sql.
 * It stores session metadata only; object bytes remain in the configured object provider.
 */
export class PostgresTransferSessionRepository implements TransferSessionRepository {
  constructor(private readonly db: TransferSqlExecutor) {}

  async create(session: TransferSession): Promise<void> {
    await this.db.query(
      `INSERT INTO gpu_transfer_sessions (${COLUMNS}) VALUES
       ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13::timestamptz,$14::timestamptz,$15::timestamptz,$16::timestamptz)`,
      [session.id, session.workerId, session.jobId, session.objectKey, session.uploadId,
        session.totalBytes, session.expectedSha256, session.partSizeBytes, JSON.stringify(session.parts),
        session.status, session.operation ?? null, session.operationOwner ?? null, session.operationExpiresAt ?? null, session.createdAt, session.updatedAt, session.expiresAt],
    );
  }

  async get(id: string): Promise<TransferSession | null> {
    const result = await this.db.query<TransferRow>(
      `SELECT ${COLUMNS} FROM gpu_transfer_sessions WHERE id = $1 LIMIT 1`, [id],
    );
    return result.rows[0] ? decode(result.rows[0]) : null;
  }

  async claimOperation(input: { id: string; workerId: string; jobId: string; operation: "complete" | "cleanup"; now: string; leaseMs: number; owner: string }): Promise<TransferSession | null> {
    const result = await this.db.query<TransferRow>(
      `UPDATE gpu_transfer_sessions SET operation = $4, operation_owner = $5, operation_expires_at = ($6::timestamptz + ($7 * interval '1 millisecond')), updated_at = $6::timestamptz
       WHERE id = $1 AND worker_id = $2 AND job_id = $3 AND status = 'uploading'
         AND (operation IS NULL OR operation_expires_at <= $6::timestamptz)
         AND expires_at > $6::timestamptz
       RETURNING ${COLUMNS}`,
      [input.id, input.workerId, input.jobId, input.operation, input.owner, input.now, input.leaseMs],
    );
    return result.rows[0] ? decode(result.rows[0]) : null;
  }

  async reclaimExpiredOperation(input: { id: string; workerId: string; jobId: string; now: string; expectedOperation: "complete" | "cleanup" }): Promise<TransferSession | null> {
    const result = await this.db.query<TransferRow>(
      `UPDATE gpu_transfer_sessions
       SET operation = NULL, operation_owner = NULL, operation_expires_at = NULL, updated_at = $4::timestamptz
       WHERE id = $1 AND worker_id = $2 AND job_id = $3 AND status = 'uploading'
         AND operation = $5 AND operation_expires_at <= $4::timestamptz
       RETURNING ${COLUMNS}`,
      [input.id, input.workerId, input.jobId, input.now, input.expectedOperation],
    );
    return result.rows[0] ? decode(result.rows[0]) : null;
  }

  async update(session: TransferSession): Promise<void> {
    const result = await this.db.query(
      `UPDATE gpu_transfer_sessions SET
        parts_json = $2::jsonb, status = $3, operation = NULL, operation_owner = NULL, operation_expires_at = NULL, updated_at = $4::timestamptz
       WHERE id = $1 AND worker_id = $5 AND job_id = $6 AND status = 'uploading'
         AND $3 IN ('completed', 'aborted')
         AND ($7::text IS NULL OR operation_owner = $7)`,
      [session.id, JSON.stringify(session.parts), session.status, session.updatedAt,
        session.workerId, session.jobId, session.operationOwner ?? null],
    );
    if (result.rowCount === 0) throw new Error("transfer_session_not_found");
  }

  async recordPart(input: { id: string; workerId: string; jobId: string; part: TransferSession["parts"][number]; updatedAt: string }): Promise<void> {
    // Single SQL statement prevents concurrent part uploads from overwriting each other's manifests.
    const result = await this.db.query(
      `UPDATE gpu_transfer_sessions SET
        parts_json = (
          SELECT COALESCE(jsonb_agg(part ORDER BY (part->>'partNumber')::integer), '[]'::jsonb)
          FROM (
            SELECT value AS part FROM jsonb_array_elements(gpu_transfer_sessions.parts_json)
              WHERE (value->>'partNumber')::integer <> $4
            UNION ALL SELECT $6::jsonb AS part
          ) AS merged
        ),
        updated_at = $5::timestamptz
       WHERE id = $1 AND worker_id = $2 AND job_id = $3 AND status = 'uploading'
         AND expires_at > $5::timestamptz`,
      [input.id, input.workerId, input.jobId, input.part.partNumber, input.updatedAt, JSON.stringify(input.part)],
    );
    if (result.rowCount === 0) throw new Error("transfer_session_not_found_or_not_uploading");
  }

  async listExpired(before: string, workerId: string, jobId: string, limit: number): Promise<TransferSession[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("transfer_cleanup_limit_invalid");
    const result = await this.db.query<TransferRow>(
      `SELECT ${COLUMNS} FROM gpu_transfer_sessions
       WHERE status = 'uploading' AND expires_at <= $1::timestamptz
         AND worker_id = $2 AND job_id = $3
       ORDER BY expires_at ASC, id ASC LIMIT $4`,
      [before, workerId, jobId, limit],
    );
    return result.rows.map(decode);
  }
}
