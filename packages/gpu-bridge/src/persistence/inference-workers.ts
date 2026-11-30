import { and, eq, gt, inArray, isNotNull, isNull, lt, ne, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { conversations, gpuJobs, messages, workerSessions } from "@axyron/db";
import { ledgerApi, releaseInference, releasePostgresInferenceInTransaction } from "@axyron/db";
import type { AppDb } from "@axyron/db";

type PgPool = { query: (text: string, values?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }> };

function parseJson(value: unknown): any {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function assertResultIdentity(requestJson: unknown, result: any) {
  const req = parseJson(requestJson)?.req ?? {};
  if (result?.modelRef !== undefined && result.modelRef !== req.modelRef) throw new Error("result_model_ref_mismatch");
  if (result?.modelSha256 !== undefined && result.modelSha256 !== req.modelSha256) throw new Error("result_model_sha256_mismatch");
  if (result?.revision !== undefined && result.revision !== req.modelRevision) throw new Error("result_model_revision_mismatch");
}

function extractText(result: any): string | null {
  const candidates = [result?.text, result?.output, result?.content, result?.response, result?.choices?.[0]?.message?.content, result?.choices?.[0]?.text];
  for (const value of candidates) if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function materializeConfirmedResultSqlite(db: AppDb, job: any): void {
  const result = parseJson(job.resultJson);
  const text = extractText(result);
  if (!text) return;
  const request = parseJson(job.requestJson);
  const conversationId = request?.conversationId;
  if (typeof conversationId !== "string") return;
  const conversation = db.select({ id: conversations.id }).from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.userId, job.userId))).get();
  if (!conversation) return;
  const existing = db.select({ id: messages.id }).from(messages).where(eq(messages.gpuJobId, job.id)).get();
  if (existing) db.update(messages).set({ content: text, role: "assistant" as any }).where(eq(messages.id, existing.id)).run();
  else db.insert(messages).values({
    id: `assistant:${job.id}`, conversationId, role: "assistant", content: text,
    gpuJobId: job.id, createdAt: new Date(),
  }).onConflictDoNothing().run();
}

async function materializeConfirmedResultPg(pool: PgPool, job: any): Promise<void> {
  const result = parseJson(job.result_json);
  const text = extractText(result);
  if (!text) return;
  const request = parseJson(job.request_json);
  const conversationId = request?.conversationId;
  if (typeof conversationId !== "string") return;
  const conversation = await pool.query(
    "SELECT id FROM conversations WHERE id=$1 AND user_id=$2 LIMIT 1",
    [conversationId, job.user_id],
  );
  if (conversation.rowCount !== 1) return;
  const existing = await pool.query("SELECT id FROM messages WHERE gpu_job_id=$1 LIMIT 1", [job.id]);
  if (existing.rowCount === 1) {
    await pool.query("UPDATE messages SET content=$1, role='assistant' WHERE id=$2", [text, existing.rows[0].id]);
  } else {
    await pool.query(
      `INSERT INTO messages(id,conversation_id,role,content,gpu_job_id,created_at)
       VALUES($1,$2,'assistant',$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
      [`assistant:${job.id}`, conversationId, text, job.id, new Date()],
    );
  }
}

export async function claimInferenceJobSqlite(db: AppDb, workerSessionId: string) {
  // Acquire SQLite's write reservation before reading eligibility. A concurrent
  // revocation must serialize before or after this claim, never between its checks.
  return db.transaction((tx) => {
    const worker = tx.select({ id: workerSessions.id }).from(workerSessions)
      .where(and(
        eq(workerSessions.id, workerSessionId), eq(workerSessions.provider, "gpu.ai"), eq(workerSessions.status, "active"),
        isNotNull(workerSessions.tokenHash), isNull(workerSessions.tokenRevokedAt),
        or(isNull(workerSessions.tokenExpiresAt), gt(workerSessions.tokenExpiresAt, new Date())),
      )).get();
    if (!worker) throw new Error("worker_not_active");

    const job = tx.select().from(gpuJobs)
      .where(and(eq(gpuJobs.status, "queued"), eq(gpuJobs.provider, "gpu.ai"), or(eq(gpuJobs.workerSessionId, workerSessionId), isNull(gpuJobs.workerSessionId)))).get();
    if (!job) return null;

    const changed = tx.update(gpuJobs).set({ status: "running", workerSessionId, workerAttempts: (job.workerAttempts ?? 0) + 1, workerClaimToken: randomUUID(), runningAt: job.runningAt ?? new Date(), lastProviderStatus: "worker_running", updatedAt: new Date() })
      .where(and(eq(gpuJobs.id, job.id), eq(gpuJobs.status, "queued"), or(eq(gpuJobs.workerSessionId, workerSessionId), isNull(gpuJobs.workerSessionId)))).run();
    const count = Number((changed as any)?.changes ?? (changed as any)?.rowCount ?? 0);
    if (!count) return null;
    const claimed = tx.select({ workerClaimToken: gpuJobs.workerClaimToken }).from(gpuJobs).where(eq(gpuJobs.id, job.id)).get();
    const request = parseJson(job.requestJson);
    const req = request?.req ?? {};
    return { id: job.id, userId: job.userId, claimToken: claimed?.workerClaimToken ?? "", request, modelRef: req.modelRef, modelRevision: req.modelRevision, modelSha256: req.modelSha256, prompt: req.prompt, maxTokens: req.maxTokens, temperature: req.temperature };
  }, { behavior: "immediate" });
}

export async function completeInferenceJobSqlite(db: AppDb, workerSessionId: string, jobId: string, claimToken: string, result: any) {
  const job = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
  if (!job) throw new Error("job_not_found");
  if (job.status === "succeeded") { materializeConfirmedResultSqlite(db, job); return { deduped: true }; }

  if (job.workerSessionId !== workerSessionId) throw new Error("worker_job_mismatch");
  if (job.workerClaimToken !== claimToken) throw new Error("worker_claim_fence_mismatch");
  if (job.status !== "running") throw new Error(`invalid_inference_job_state:${job.status}`);
  assertResultIdentity(job.requestJson, result);
  const text = extractText(result);
  if (!text) throw new Error("assistant_result_missing");
  const settled = ledgerApi(db).settleInference(job.userId, jobId, job.reservedCredits, job.reservedCredits, {
    result: { ...result, text, confirmed: true, workerSessionId },
    providerStatus: "worker_succeeded",
    expectedWorkerClaim: { workerSessionId, claimToken },
  });
  materializeConfirmedResultSqlite(db, {
    ...job,
    resultJson: JSON.stringify({ ...result, text, confirmed: true, workerSessionId }),
  });
  return settled;
}

export async function failInferenceJobSqlite(db: AppDb, workerSessionId: string, jobId: string, claimToken: string, error: string, canceled = false, forceTerminal = false) {
  const job = db.select().from(gpuJobs).where(eq(gpuJobs.id, jobId)).get();
  if (!job) throw new Error("job_not_found");
  if (job.status === "failed" || job.status === "canceled") return { deduped: true };
  if (job.workerSessionId !== workerSessionId) throw new Error("worker_job_mismatch");
  if (job.workerClaimToken !== claimToken) throw new Error("worker_claim_fence_mismatch");
  if (job.status !== "running" && job.status !== "queued") throw new Error(`invalid_inference_job_state:${job.status}`);
  const maxAttempts = 3;
  if (!canceled && !forceTerminal && (job.workerAttempts ?? 0) < maxAttempts) {
    const changed = db.update(gpuJobs).set({
      status: "queued",
      workerSessionId: null,
      workerClaimToken: null,
      runningAt: null,
      error: error.slice(0, 500),
      lastProviderStatus: "worker_retry_queued",
      updatedAt: new Date(),
    }).where(and(eq(gpuJobs.id, jobId), eq(gpuJobs.status, job.status as any), eq(gpuJobs.workerSessionId, workerSessionId), eq(gpuJobs.workerClaimToken, claimToken))).run();
    if (Number((changed as any)?.changes ?? (changed as any)?.rowCount ?? 0) === 1) return { requeued: true, attempt: job.workerAttempts, maxAttempts };
    throw new Error("worker_claim_fence_mismatch");
  }
  return ledgerApi(db).releaseInference(job.userId, jobId, job.reservedCredits, canceled ? "canceled" : "failed", error, { workerSessionId, claimToken });
}

export async function claimInferenceJobPg(pool: PgPool, workerSessionId: string) {
  const result = await pool.query(
    `WITH candidate AS (
       SELECT g.id FROM gpu_jobs g
       JOIN worker_sessions w ON w.id=$1
       WHERE w.provider='gpu.ai' AND w.status='active' AND w.token_hash IS NOT NULL AND w.token_revoked_at IS NULL
         AND (w.token_expires_at IS NULL OR w.token_expires_at > NOW())
         AND g.status='queued' AND g.provider='gpu.ai' AND (g.worker_session_id=$1 OR g.worker_session_id IS NULL)
       ORDER BY g.created_at ASC LIMIT 1 FOR SHARE OF w FOR UPDATE OF g SKIP LOCKED
     )
     UPDATE gpu_jobs g SET status='running', worker_session_id=$1, worker_attempts=g.worker_attempts+1,
         worker_claim_token=$2, running_at=COALESCE(g.running_at,NOW()), last_provider_status='worker_running', updated_at=NOW()
     FROM candidate c WHERE g.id=c.id
     RETURNING g.id,g.user_id,g.request_json,g.reserved_credits,g.worker_claim_token`,
    [workerSessionId, randomUUID()],
  );
  if (!result.rowCount) return null;
  const row = result.rows[0];
  const request = row.request_json;
  const req = parseJson(request)?.req ?? {};
  return { id: row.id, userId: row.user_id, claimToken: row.worker_claim_token, request: parseJson(request), modelRef: req.modelRef, modelRevision: req.modelRevision, modelSha256: req.modelSha256, prompt: req.prompt, maxTokens: req.maxTokens, temperature: req.temperature };
}

export async function completeInferenceJobPg(pool: PgPool, workerSessionId: string, jobId: string, claimToken: string, result: any) {
  const job = await pool.query("SELECT id,user_id,status,worker_session_id,worker_claim_token,reserved_credits,request_json,result_json FROM gpu_jobs WHERE id=$1 FOR UPDATE", [jobId]);
  if (!job.rowCount) throw new Error("job_not_found");
  const row = job.rows[0];
  if (row.status === "succeeded") { await materializeConfirmedResultPg(pool, row); return { deduped: true }; }

  if (row.worker_session_id !== workerSessionId) throw new Error("worker_job_mismatch");
  if (row.worker_claim_token !== claimToken) throw new Error("worker_claim_fence_mismatch");
  if (row.status !== "running") throw new Error(`invalid_inference_job_state:${row.status}`);
  assertResultIdentity(row.request_json, result);
  const text = extractText(result);
  if (!text) throw new Error("assistant_result_missing");
  const settled = await ledgerApi(pool).settleInference(row.user_id, jobId, row.reserved_credits, row.reserved_credits, {
    result: { ...result, text, confirmed: true, workerSessionId },
    providerStatus: "worker_succeeded",
    expectedWorkerClaim: { workerSessionId, claimToken },
  });
  await materializeConfirmedResultPg(pool, {
    ...row,
    result_json: JSON.stringify({ ...result, text, confirmed: true, workerSessionId }),
  });
  return settled;
}

export async function failInferenceJobPg(pool: PgPool, workerSessionId: string, jobId: string, claimToken: string, error: string, canceled = false, forceTerminal = false) {
  const job = await pool.query("SELECT id,user_id,status,worker_session_id,worker_claim_token,worker_attempts,reserved_credits FROM gpu_jobs WHERE id=$1", [jobId]);
  if (!job.rowCount) throw new Error("job_not_found");
  const row = job.rows[0];
  if (row.status === "failed" || row.status === "canceled") return { deduped: true };
  if (row.worker_session_id !== workerSessionId) throw new Error("worker_job_mismatch");
  if (row.worker_claim_token !== claimToken) throw new Error("worker_claim_fence_mismatch");
  if (row.status !== "running" && row.status !== "queued") throw new Error(`invalid_inference_job_state:${row.status}`);
  const maxAttempts = 3;
  const attempts = Number(row.worker_attempts ?? 0);
  if (!canceled && !forceTerminal && attempts < maxAttempts) {
    const changed = await pool.query(
      `UPDATE gpu_jobs SET status='queued',worker_session_id=NULL,worker_claim_token=NULL,running_at=NULL,
        error=$3,last_provider_status='worker_retry_queued',updated_at=NOW()
        WHERE id=$1 AND status=$2 AND worker_session_id=$4 AND worker_claim_token=$5`,
      [jobId, row.status, error.slice(0, 500), workerSessionId, claimToken],
    );
    if (changed.rowCount === 1) return { requeued: true, attempt: attempts, maxAttempts };
    throw new Error("worker_claim_fence_mismatch");
  }
  return ledgerApi(pool).releaseInference(row.user_id, jobId, row.reserved_credits, canceled ? "canceled" : "failed", error, { workerSessionId, claimToken });
}

export interface InferenceWorkerRecoverySummary {
  scanned: number;
  requeued: number;
  skipped: number;
  errors: Array<{ jobId: string; error: string }>;
}

export async function recoverStaleInferenceJobsSqlite(db: AppDb, opts: { heartbeatTimeoutMinutes?: number; limit?: number } = {}): Promise<InferenceWorkerRecoverySummary> {
  const minutes = Math.min(Math.max(Math.trunc(opts.heartbeatTimeoutMinutes ?? 5), 1), 120);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
  const cutoff = new Date(Date.now() - minutes * 60_000);
  const rows = db.select({ id: gpuJobs.id }).from(gpuJobs)
    .leftJoin(workerSessions, eq(gpuJobs.workerSessionId, workerSessions.id))
    .where(and(
      eq(gpuJobs.status, "running"),
      eq(gpuJobs.provider, "gpu.ai"),
      isNotNull(gpuJobs.workerSessionId),
      lt(gpuJobs.updatedAt, cutoff),
      or(
        isNull(workerSessions.id),
        ne(workerSessions.status, "active"),
        isNull(workerSessions.lastHeartbeatAt),
        lt(workerSessions.lastHeartbeatAt, cutoff),
      ),
    ))
    .orderBy(gpuJobs.updatedAt)
    .limit(limit).all();
  const summary: InferenceWorkerRecoverySummary = { scanned: rows.length, requeued: 0, skipped: 0, errors: [] };

  for (const candidate of rows) {
    try {
      // Re-read and act under one IMMEDIATE transaction. This serializes recovery
      // against heartbeat writes, claims, completion, and administrative revocation.
      const outcome = db.transaction((tx) => {
        const job = tx.select().from(gpuJobs).where(and(
          eq(gpuJobs.id, candidate.id), eq(gpuJobs.status, "running"),
          eq(gpuJobs.provider, "gpu.ai"), isNotNull(gpuJobs.workerSessionId),
        )).get();
        if (!job?.workerSessionId || !job.workerClaimToken) return "skipped" as const;

        const worker = tx.select().from(workerSessions).where(eq(workerSessions.id, job.workerSessionId)).get();
        const heartbeatAt = worker?.lastHeartbeatAt?.getTime?.() ?? (worker?.lastHeartbeatAt ? Number(worker.lastHeartbeatAt) : 0);
        const stale = !worker || worker.status !== "active" || !heartbeatAt || heartbeatAt < cutoff.getTime();
        if (!stale) return "skipped" as const;

        const maxAttempts = 3;
        if ((job.workerAttempts ?? 0) >= maxAttempts) {
          releaseInference(db,
            job.userId, job.id, job.reservedCredits, "failed",
            "inference_worker_heartbeat_expired_max_retries",
            { workerSessionId: job.workerSessionId, claimToken: job.workerClaimToken },
          );
          return "terminal" as const;
        }

        const changed = tx.update(gpuJobs).set({
          status: "queued", workerSessionId: null, workerClaimToken: null, runningAt: null,
          lastProviderStatus: "worker_stale_requeued",
          error: "inference_worker_heartbeat_expired", updatedAt: new Date(),
        }).where(and(
          eq(gpuJobs.id, job.id), eq(gpuJobs.status, "running"),
          eq(gpuJobs.workerSessionId, job.workerSessionId),
          eq(gpuJobs.workerClaimToken, job.workerClaimToken),
        )).run();
        const count = Number((changed as any)?.changes ?? (changed as any)?.rowCount ?? 0);
        return count === 1 ? "requeued" as const : "skipped" as const;
      }, { behavior: "immediate" });

      if (outcome === "requeued") summary.requeued += 1;
      else if (outcome === "skipped") summary.skipped += 1;
    } catch (error) {
      summary.errors.push({ jobId: candidate.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return summary;
}

export async function recoverStaleInferenceJobsPg(pool: PgPool, opts: { heartbeatTimeoutMinutes?: number; limit?: number } = {}): Promise<InferenceWorkerRecoverySummary> {
  const minutes = Math.min(Math.max(Math.trunc(opts.heartbeatTimeoutMinutes ?? 5), 1), 120);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
  const result = await pool.query(
    `SELECT g.id,g.worker_session_id,g.worker_claim_token
       FROM gpu_jobs g
       LEFT JOIN worker_sessions w ON w.id=g.worker_session_id
      WHERE g.status='running' AND g.provider='gpu.ai' AND g.worker_session_id IS NOT NULL
        AND g.updated_at < NOW() - ($1::int * INTERVAL '1 minute')
        AND (w.id IS NULL OR w.status <> 'active' OR w.last_heartbeat_at IS NULL
          OR w.last_heartbeat_at < NOW() - ($1::int * INTERVAL '1 minute'))
      ORDER BY g.updated_at ASC LIMIT $2`,
    [minutes, limit],
  );
  const summary: InferenceWorkerRecoverySummary = { scanned: result.rows.length, requeued: 0, skipped: 0, errors: [] };

  for (const candidate of result.rows) {
    try {
      // Follow the same lock order as claim: worker session first, then job.
      // Heartbeat/revocation and recovery therefore serialize on the worker row.
      const client = await (pool as any).connect();
      let outcome: "requeued" | "skipped" | "terminal" = "skipped";
      try {
        await client.query("BEGIN");
        const workerResult = await client.query(
          `SELECT id,status,last_heartbeat_at,
                  (status <> 'active' OR last_heartbeat_at IS NULL
                    OR last_heartbeat_at < NOW() - ($2::int * INTERVAL '1 minute')) AS is_stale
             FROM worker_sessions WHERE id=$1 FOR UPDATE`,
          [candidate.worker_session_id, minutes],
        );
        const worker = workerResult.rows[0];
        // Read without locking first so the terminal path can acquire locks in the
        // ledger's canonical order: worker session -> user -> job.
        const snapshotResult = await client.query(
          `SELECT id,user_id,status,worker_session_id,worker_claim_token,worker_attempts,reserved_credits
             FROM gpu_jobs WHERE id=$1`,
          [candidate.id],
        );
        const snapshot = snapshotResult.rows[0];
        if (!snapshot || snapshot.status !== "running"
          || snapshot.worker_session_id !== candidate.worker_session_id
          || snapshot.worker_claim_token !== candidate.worker_claim_token) {
          outcome = "skipped";
        } else {
          const stale = !worker || worker.is_stale === true;
          if (!stale) {
            outcome = "skipped";
          } else if (Number(snapshot.worker_attempts ?? 0) >= 3) {
            const released = await releasePostgresInferenceInTransaction(
              client,
              snapshot.user_id,
              snapshot.id,
              Number(snapshot.reserved_credits ?? 0),
              "failed",
              "inference_worker_heartbeat_expired_max_retries",
              { workerSessionId: snapshot.worker_session_id, claimToken: snapshot.worker_claim_token },
            );
            outcome = released.ignored === "already_succeeded" ? "skipped" : "terminal";
          } else {
            const jobResult = await client.query(
              `SELECT id,status,worker_session_id,worker_claim_token
                 FROM gpu_jobs WHERE id=$1 FOR UPDATE`,
              [candidate.id],
            );
            const job = jobResult.rows[0];
            if (!job || job.status !== "running"
              || job.worker_session_id !== candidate.worker_session_id
              || job.worker_claim_token !== candidate.worker_claim_token) {
              outcome = "skipped";
            } else {
              const changed = await client.query(
                `UPDATE gpu_jobs SET status='queued',worker_session_id=NULL,worker_claim_token=NULL,running_at=NULL,
                  last_provider_status='worker_stale_requeued',error='inference_worker_heartbeat_expired',updated_at=NOW()
                  WHERE id=$1 AND status='running' AND worker_session_id=$2 AND worker_claim_token=$3`,
                [job.id, job.worker_session_id, job.worker_claim_token],
              );
              outcome = changed.rowCount === 1 ? "requeued" : "skipped";
            }
          }
        }
        await client.query("COMMIT");
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch { /* preserve original failure */ }
        throw error;
      } finally {
        client.release();
      }

      if (outcome === "requeued") summary.requeued += 1;
      else if (outcome === "skipped") summary.skipped += 1;
    } catch (error) {
      summary.errors.push({ jobId: candidate.id, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return summary;
}
