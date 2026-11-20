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
  parts_json: TransferSession["parts"] | string; status: TransferSession["status"];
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
  };
}
const COLUMNS = `id, worker_id, job_id, object_key, upload_id, total_bytes, expected_sha256,
  part_size_bytes, parts_json, status, created_at, updated_at, expires_at`;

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
       ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::timestamptz,$12::timestamptz,$13::timestamptz)`,
      [session.id, session.workerId, session.jobId, session.objectKey, session.uploadId,
        session.totalBytes, session.expectedSha256, session.partSizeBytes, JSON.stringify(session.parts),
        session.status, session.createdAt, session.updatedAt, session.expiresAt],
    );
  }

  async get(id: string): Promise<TransferSession | null> {
    const result = await this.db.query<TransferRow>(
      `SELECT ${COLUMNS} FROM gpu_transfer_sessions WHERE id = $1 LIMIT 1`, [id],
    );
    return result.rows[0] ? decode(result.rows[0]) : null;
  }

  async update(session: TransferSession): Promise<void> {
    const result = await this.db.query(
      `UPDATE gpu_transfer_sessions SET
        parts_json = $2::jsonb, status = $3, updated_at = $4::timestamptz
       WHERE id = $1 AND worker_id = $5 AND job_id = $6 AND status = 'uploading'
         AND $3 IN ('completed', 'aborted')`,
      [session.id, JSON.stringify(session.parts), session.status, session.updatedAt,
        session.workerId, session.jobId],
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
