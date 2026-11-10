import { randomUUID } from "node:crypto";

type PgPoolLike = {
  connect(): Promise<{
    query(sql: string, values?: unknown[]): Promise<{ rowCount: number | null; rows: any[] }>;
    release(): void;
  }>;
};

/** Creates a worker session and its audit event atomically in PostgreSQL. */
export async function createPgWorker(
  pool: PgPoolLike,
  actorUserId: string,
  input: { provider: string; label: string; capabilities?: string[] },
) {
  if (typeof input.provider !== "string" || !input.provider.trim() || input.provider.length > 64) throw new Error("worker_provider_invalid");
  if (typeof input.label !== "string" || !input.label.trim() || input.label.length > 160) throw new Error("worker_label_invalid");
  if (input.capabilities !== undefined && (!Array.isArray(input.capabilities) || input.capabilities.length > 64 || input.capabilities.some((v) => typeof v !== "string" || v.length > 96))) {
    throw new Error("worker_capabilities_invalid");
  }

  const client = await pool.connect();
  const id = randomUUID();
  const now = new Date();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO worker_sessions
        (id, provider, label, status, readiness, capabilities_json, created_at, updated_at)
       VALUES ($1,$2,$3,'pending','simulated',$4::jsonb,$5,$5)`,
      [id, input.provider.trim(), input.label.trim(), JSON.stringify(input.capabilities ?? []), now],
    );
    await client.query(
      `INSERT INTO audit_log (id, actor_user_id, action, target_type, target_id, meta_json, created_at)
       VALUES ($1,$2,'gpu_bridge.worker_created','worker_session',$3,$4::jsonb,$5)`,
      [randomUUID(), actorUserId, id, JSON.stringify({ provider: input.provider.trim() }), now],
    );
    await client.query("COMMIT");
    return { id };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/** Registers a worker with a pre-hashed token; raw credentials never enter PostgreSQL. */
export async function registerPgWorkerSession(
  pool: PgPoolLike,
  id: string,
  hardware: unknown,
  tokenHash: string,
  tokenTtlHours = 24,
) {
  if (!Number.isInteger(tokenTtlHours) || tokenTtlHours < 1 || tokenTtlHours > 168) throw new Error("invalid_token_ttl");
  if (typeof tokenHash !== "string" || !/^[a-f0-9]{64}$/i.test(tokenHash)) throw new Error("worker_token_hash_invalid");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + tokenTtlHours * 3_600_000);
  const result = await pool.connect();
  try {
    const updated = await result.query(
      `UPDATE worker_sessions
       SET status='registered', readiness='prepared', hardware_json=$2::jsonb,
           token_hash=$3, token_expires_at=$4, token_revoked_at=NULL,
           last_heartbeat_at=$5, updated_at=$5
       WHERE id=$1 AND status <> 'revoked'`,
      [id, JSON.stringify(hardware ?? {}), tokenHash, expiresAt, now],
    );
    if (updated.rowCount !== 1) throw new Error("worker_not_found_or_revoked");
    return { expiresAt };
  } finally {
    result.release();
  }
}
