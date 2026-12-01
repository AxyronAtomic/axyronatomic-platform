import { Hono } from "hono";
import { z } from "zod/v3";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { state } from "../lib/state.ts";
import { isPg, pg } from "../lib/db.ts";

export const coreCapabilities = new Hono<Authed>();
coreCapabilities.use("*", requireAuth);

coreCapabilities.get("/installations/:installationId", async (c) => {
  const installationId = c.req.param("installationId");
  if (!z.string().uuid().safeParse(installationId).success) {
    return c.json({ ok: false, error: "invalid_input" }, 400);
  }
  const userId = c.get("user").id;

  if (isPg()) {
    const installation = await pg().query(
      `SELECT id FROM core_installations
       WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1`,
      [installationId, userId],
    );
    if (!installation.rowCount) return c.json({ ok: false, error: "installation_not_found" }, 404);
    const result = await pg().query(
      `SELECT id,agent_id,skill_id,tool_id,action,resource,risk_level,
              approval_required,limits_json,expires_at,created_at
       FROM core_capability_grants
       WHERE user_id=$1 AND installation_id=$2
         AND revoked_at IS NULL AND expires_at > now()
       ORDER BY agent_id,skill_id,tool_id,action,created_at DESC`,
      [userId, installationId],
    );
    return c.json({ ok: true, installationId, grants: result.rows });
  }

  const installation = state.sqlite.prepare(
    "SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1",
  ).get(installationId, userId);
  if (!installation) return c.json({ ok: false, error: "installation_not_found" }, 404);
  const rows = state.sqlite.prepare(
    `SELECT id,agent_id,skill_id,tool_id,action,resource,risk_level,
            approval_required,limits_json,expires_at,created_at
     FROM core_capability_grants
     WHERE user_id=? AND installation_id=?
       AND revoked_at IS NULL AND expires_at > ?
     ORDER BY agent_id,skill_id,tool_id,action,created_at DESC`,
  ).all(userId, installationId, Date.now());
  return c.json({
    ok: true,
    installationId,
    grants: rows.map((row: any) => ({
      ...row,
      approval_required: Boolean(row.approval_required),
      limits_json: typeof row.limits_json === "string" ? JSON.parse(row.limits_json) : {},
    })),
  });
});
