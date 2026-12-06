import { createMiddleware } from "hono/factory";
import { getPg, isPostgresRuntime, state } from "../lib/state.ts";
import { COMPUTE_WORKER_TOKEN_PATTERN, hashComputeWorkerToken } from "../lib/compute-credentials.ts";
import { computeWorkerApiEnabled } from "../lib/compute-flags.ts";

export type ComputeWorkerContext = {
  Variables: {
    computeNode: { id: string; ownerUserId: string };
    computeCredentialId: string;
  };
};

function requestId(c: any): string | undefined {
  return c.res.headers.get("x-request-id") || undefined;
}

/**
 * Authenticate a Compute worker with a per-node bearer credential.
 *
 * A token alone is not enough: the node must still be approved. Suspension or
 * revocation therefore invalidates access even if an old token is replayed.
 */
export const requireComputeNode = createMiddleware<ComputeWorkerContext>(async (c, next) => {
  if (!computeWorkerApiEnabled()) {
    return c.json({ ok: false, error: "compute_worker_api_disabled", ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 503);
  }
  const header = c.req.header("authorization") || "";
  const raw = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!raw || !COMPUTE_WORKER_TOKEN_PATTERN.test(raw)) {
    return c.json({ ok: false, error: "compute_worker_unauthorized", ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 401);
  }
  const now = Date.now();
  const tokenHash = hashComputeWorkerToken(raw);
  try {
    if (isPostgresRuntime()) {
      const result = await getPg().query(
        `SELECT c.id AS credential_id, c.node_id, c.expires_at_ms, c.last_used_at_ms,
                n.owner_user_id, n.status AS node_status
         FROM compute_node_credentials c
         JOIN compute_nodes n ON n.id = c.node_id
         WHERE c.token_hash = $1 AND c.status = 'active'
         LIMIT 1`,
        [tokenHash],
      );
      const row = result.rows[0];
      if (!row || Number(row.expires_at_ms) <= now) {
        return c.json({ ok: false, error: "compute_worker_unauthorized", ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 401);
      }
      if (row.node_status !== "approved") {
        return c.json({ ok: false, error: "compute_node_not_approved", nodeStatus: row.node_status, ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 403);
      }
      c.set("computeNode", { id: String(row.node_id), ownerUserId: String(row.owner_user_id) });
      c.set("computeCredentialId", String(row.credential_id));
      if (!row.last_used_at_ms || now - Number(row.last_used_at_ms) > 60_000) {
        await getPg().query(
          "UPDATE compute_node_credentials SET last_used_at_ms=$1 WHERE id=$2 AND status='active'",
          [now, row.credential_id],
        );
      }
    } else {
      const row = state.sqlite.prepare(
        `SELECT c.id AS credential_id, c.node_id, c.expires_at_ms, c.last_used_at_ms,
                n.owner_user_id, n.status AS node_status
         FROM compute_node_credentials c
         JOIN compute_nodes n ON n.id = c.node_id
         WHERE c.token_hash = ? AND c.status = 'active'
         LIMIT 1`,
      ).get(tokenHash) as any;
      if (!row || Number(row.expires_at_ms) <= now) {
        return c.json({ ok: false, error: "compute_worker_unauthorized", ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 401);
      }
      if (row.node_status !== "approved") {
        return c.json({ ok: false, error: "compute_node_not_approved", nodeStatus: row.node_status, ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 403);
      }
      c.set("computeNode", { id: String(row.node_id), ownerUserId: String(row.owner_user_id) });
      c.set("computeCredentialId", String(row.credential_id));
      if (!row.last_used_at_ms || now - Number(row.last_used_at_ms) > 60_000) {
        state.sqlite.prepare(
          "UPDATE compute_node_credentials SET last_used_at_ms=? WHERE id=? AND status='active'",
        ).run(now, row.credential_id);
      }
    }
  } catch {
    return c.json({ ok: false, error: "compute_worker_auth_unavailable", ...(requestId(c) ? { requestId: requestId(c) } : {}) }, 503);
  }
  await next();
});
