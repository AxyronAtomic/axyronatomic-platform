import { Hono } from "hono";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { getPg, isPostgresRuntime, state } from "../lib/state.ts";
import { issueComputeNodeCredential, revokeComputeNodeCredentials } from "../lib/compute-credentials.ts";

export const computeNodes = new Hono<Authed>();
computeNodes.use("*", requireAuth);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function rid(c: any): string | undefined {
  return c.res.headers.get("x-request-id") || undefined;
}

function error(c: any, status: number, code: string, extra: Record<string, unknown> = {}) {
  return c.json({ ok: false, error: code, ...extra, ...(rid(c) ? { requestId: rid(c) } : {}) }, status);
}

async function readOptionalBody(c: any): Promise<{ ok: true; body: any } | { ok: false }> {
  const parsed = await readJsonBodySafe(c);
  if (!parsed.ok) return { ok: false };
  const body = parsed.data;
  if (body !== null && (typeof body !== "object" || Array.isArray(body))) return { ok: false };
  return { ok: true, body: body ?? {} };
}

async function ownsNode(nodeId: string, userId: string): Promise<{ ok: true; status: string } | { ok: false }> {
  try {
    const row = isPostgresRuntime()
      ? (await getPg().query("SELECT status FROM compute_nodes WHERE id=$1 AND owner_user_id=$2 LIMIT 1", [nodeId, userId])).rows[0]
      : state.sqlite.prepare("SELECT status FROM compute_nodes WHERE id=? AND owner_user_id=? LIMIT 1").get(nodeId, userId) as any;
    return row ? { ok: true, status: String(row.status) } : { ok: false };
  } catch {
    throw new Error("compute_nodes_unavailable");
  }
}

computeNodes.get("/:id/credentials", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_node_id");
  const user = c.get("user");
  try {
    const owned = await ownsNode(id, user.id);
    if (!owned.ok) return error(c, 404, "compute_node_not_found");
    const rows = isPostgresRuntime()
      ? (await getPg().query(
          `SELECT id, token_prefix AS "tokenPrefix", status, expires_at_ms AS "expiresAtMs",
                  created_at_ms AS "createdAtMs", last_used_at_ms AS "lastUsedAtMs",
                  revoked_at_ms AS "revokedAtMs", revoke_reason AS "revokeReason"
           FROM compute_node_credentials WHERE node_id=$1 ORDER BY created_at_ms DESC LIMIT 20`,
          [id],
        )).rows
      : state.sqlite.prepare(
          `SELECT id, token_prefix AS tokenPrefix, status, expires_at_ms AS expiresAtMs,
                  created_at_ms AS createdAtMs, last_used_at_ms AS lastUsedAtMs,
                  revoked_at_ms AS revokedAtMs, revoke_reason AS revokeReason
           FROM compute_node_credentials WHERE node_id=? ORDER BY created_at_ms DESC LIMIT 20`,
        ).all(id);
    const credentials = (rows as any[]).map((row) => ({
      ...row,
      expiresAtMs: Number(row.expiresAtMs),
      createdAtMs: Number(row.createdAtMs),
      lastUsedAtMs: row.lastUsedAtMs == null ? null : Number(row.lastUsedAtMs),
      revokedAtMs: row.revokedAtMs == null ? null : Number(row.revokedAtMs),
    }));
    return c.json({ ok: true, nodeId: id, nodeStatus: owned.status, credentials });
  } catch {
    return error(c, 503, "compute_credentials_unavailable");
  }
});

computeNodes.post("/:id/credentials", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_node_id");
  const parsed = await readOptionalBody(c);
  if (!parsed.ok) return error(c, 400, "invalid_json");
  const user = c.get("user");
  const result = await issueComputeNodeCredential({
    nodeId: id,
    ownerUserId: user.id,
    actorUserId: user.id,
    reason: parsed.body.reason,
  });
  if (!result.ok) {
    if (result.error === "not_found") return error(c, 404, "compute_node_not_found");
    if (result.error === "not_approved") return error(c, 409, "compute_node_not_approved");
    return error(c, 503, "compute_credentials_unavailable");
  }
  c.header("cache-control", "no-store");
  return c.json({
    ok: true,
    nodeId: id,
    rotated: result.rotated,
    credential: {
      id: result.credential.id,
      token: result.credential.token,
      tokenPrefix: result.credential.tokenPrefix,
      expiresAtMs: result.credential.expiresAtMs,
    },
    warning: "El token solo se muestra una vez. Guárdalo en el almacén seguro del agente.",
  }, 201);
});

computeNodes.post("/:id/credentials/revoke", async (c) => {
  const id = c.req.param("id");
  if (!UUID.test(id)) return error(c, 400, "invalid_node_id");
  const parsed = await readOptionalBody(c);
  if (!parsed.ok) return error(c, 400, "invalid_json");
  const user = c.get("user");
  const result = await revokeComputeNodeCredentials({
    nodeId: id,
    ownerUserId: user.id,
    actorUserId: user.id,
    reason: parsed.body.reason,
  });
  if (!result.ok) {
    if (result.error === "not_found") return error(c, 404, "compute_node_not_found");
    return error(c, 503, "compute_credentials_unavailable");
  }
  return c.json({ ok: true, nodeId: id, revoked: result.revoked });
});
