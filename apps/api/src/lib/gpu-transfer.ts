import { ResumableObjectTransfers, PostgresTransferSessionRepository, SqliteTransferSessionRepository, type TransferAction, type TransferAuthorizer } from "@axyron/gpu-bridge";
import { getDb, getPg, isPostgresRuntime } from "./state.ts";
import { getObjectStorageProvider } from "./object-storage.ts";
import { getSqlite } from "@axyron/db";

let service: ResumableObjectTransfers | null = null;

const actionFor = (action: TransferAction) => {
  switch (action) {
    case "upload":
    case "resume":
    case "cleanup":
      return "checkpoint";
    case "complete":
      return "complete";
  }
};

async function authorizeTransfer(input: { workerId: string; jobId: string; action: TransferAction }): Promise<boolean> {
  const requiredAction = actionFor(input.action);
  if (isPostgresRuntime()) {
    const result = await getPg().query(
      `SELECT 1
         FROM worker_sessions w
         JOIN job_authorizations a ON a.worker_session_id = w.id
        WHERE w.id = $1 AND a.job_id = $2
          AND w.status = 'active' AND w.token_revoked_at IS NULL
          AND a.revoked_at IS NULL AND a.expires_at > NOW()
          AND (a.actions_json ? $3)
        LIMIT 1`,
      [input.workerId, input.jobId, requiredAction],
    );
    return result.rowCount === 1;
  }

  const bridge = await import("@axyron/gpu-bridge");
  try {
    bridge.authorizeWorkerJobAction(getDb(), input.workerId, input.jobId, requiredAction);
    return true;
  } catch {
    return false;
  }
}

/**
 * Application-owned transfer service. The storage provider and durable session
 * repository are selected from the same runtime configuration as the API DB.
 * No memory/local fallback is introduced for production.
 */
export function getGpuTransferService(): ResumableObjectTransfers {
  if (service) return service;

  const storage = getObjectStorageProvider();
  const sessions = isPostgresRuntime()
    ? new PostgresTransferSessionRepository(getPg())
    : new SqliteTransferSessionRepository(getSqlite(getDb())!);

  service = new ResumableObjectTransfers(storage, sessions, authorizeTransfer);
  return service;
}

export function resetGpuTransferServiceForTests() {
  service = null;
}
