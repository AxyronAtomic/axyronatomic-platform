import type { TransferSession, TransferSessionRepository } from "./transfers.ts";

export interface SqliteTransferExecutor {
  prepare(sql: string): {
    run(...values: unknown[]): { changes: number };
    get(...values: unknown[]): unknown;
    all(...values: unknown[]): unknown[];
  };
  transaction<T>(fn: () => T): () => T;
}

type TransferRow = {
  id: string; worker_id: string; job_id: string; object_key: string; upload_id: string;
  total_bytes: number; expected_sha256: string; part_size_bytes: number;
  parts_json: TransferSession["parts"] | string; status: TransferSession["status"];
  created_at: string; updated_at: string; expires_at: string;
};

const decode = (row: TransferRow): TransferSession => {
  const parts = typeof row.parts_json === "string" ? JSON.parse(row.parts_json) : row.parts_json;
  if (!Array.isArray(parts)) throw new Error("transfer_session_parts_invalid");
  return {
    id: row.id, workerId: row.worker_id, jobId: row.job_id, objectKey: row.object_key,
    uploadId: row.upload_id, totalBytes: Number(row.total_bytes), expectedSha256: row.expected_sha256,
    partSizeBytes: Number(row.part_size_bytes), parts, status: row.status,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
  };
};

const COLUMNS = `id, worker_id, job_id, object_key, upload_id, total_bytes, expected_sha256,
  part_size_bytes, parts_json, status, created_at, updated_at, expires_at`;

export class SqliteTransferSessionRepository implements TransferSessionRepository {
  constructor(private readonly db: SqliteTransferExecutor) {}

  async create(session: TransferSession): Promise<void> {
    this.db.prepare(
      `INSERT INTO gpu_transfer_sessions (${COLUMNS}) VALUES
       (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      session.id, session.workerId, session.jobId, session.objectKey, session.uploadId,
      session.totalBytes, session.expectedSha256, session.partSizeBytes, JSON.stringify(session.parts),
      session.status, session.createdAt, session.updatedAt, session.expiresAt,
    );
  }

  async get(id: string): Promise<TransferSession | null> {
    const row = this.db.prepare(
      `SELECT ${COLUMNS} FROM gpu_transfer_sessions WHERE id = ? LIMIT 1`,
    ).get(id) as TransferRow | undefined;
    return row ? decode(row) : null;
  }

  async update(session: TransferSession): Promise<void> {
    const result = this.db.prepare(
      `UPDATE gpu_transfer_sessions SET parts_json = ?, status = ?, updated_at = ?
       WHERE id = ? AND worker_id = ? AND job_id = ? AND status = 'uploading'
         AND ? IN ('completed', 'aborted')`,
    ).run(
      JSON.stringify(session.parts), session.status, session.updatedAt,
      session.id, session.workerId, session.jobId, session.status,
    );
    if (result.changes === 0) throw new Error("transfer_session_not_found");
  }

  async recordPart(input: {
    id: string; workerId: string; jobId: string; part: TransferSession["parts"][number]; updatedAt: string;
  }): Promise<void> {
    const transaction = this.db.transaction(() => {
      const row = this.db.prepare(
        `SELECT parts_json FROM gpu_transfer_sessions
         WHERE id = ? AND worker_id = ? AND job_id = ? AND status = 'uploading' AND expires_at > ?`,
      ).get(input.id, input.workerId, input.jobId, input.updatedAt) as { parts_json: string } | undefined;
      if (!row) throw new Error("transfer_session_not_found_or_not_uploading");
      const parts = JSON.parse(row.parts_json) as TransferSession["parts"];
      if (!Array.isArray(parts)) throw new Error("transfer_session_parts_invalid");
      const next = [...parts.filter(part => part.partNumber !== input.part.partNumber), input.part]
        .sort((a, b) => a.partNumber - b.partNumber);
      const result = this.db.prepare(
        `UPDATE gpu_transfer_sessions SET parts_json = ?, updated_at = ?
         WHERE id = ? AND worker_id = ? AND job_id = ? AND status = 'uploading'`,
      ).run(JSON.stringify(next), input.updatedAt, input.id, input.workerId, input.jobId);
      if (result.changes === 0) throw new Error("transfer_session_not_found_or_not_uploading");
    });
    transaction();
  }

  async listExpired(before: string, workerId: string, jobId: string, limit: number): Promise<TransferSession[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000) throw new Error("transfer_cleanup_limit_invalid");
    const rows = this.db.prepare(
      `SELECT ${COLUMNS} FROM gpu_transfer_sessions
       WHERE status = 'uploading' AND expires_at <= ? AND worker_id = ? AND job_id = ?
       ORDER BY expires_at ASC, id ASC LIMIT ?`,
    ).all(before, workerId, jobId, limit) as TransferRow[];
    return rows.map(decode);
  }
}
