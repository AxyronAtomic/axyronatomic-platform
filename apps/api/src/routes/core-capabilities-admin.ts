import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID } from "node:crypto";
import { requireAuth, requirePermission, type Authed } from "../middleware/auth.ts";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";

export const coreCapabilitiesAdmin = new Hono<Authed>();
coreCapabilitiesAdmin.use("*", requireAuth, requirePermission("billing:manage"));

const grantSchema = z.object({
  userId: z.string().trim().min(1).max(128),
  installationId: z.string().uuid(),
  agentId: z.string().trim().min(1).max(128),
  skillId: z.string().trim().min(1).max(128),
  toolId: z.string().trim().min(1).max(128),
  action: z.string().trim().min(1).max(128),
  resource: z.string().trim().min(1).max(512),
  riskLevel: z.enum(["read_only", "proposal", "controlled_write"]),
  approvalRequired: z.boolean().default(false),
  limits: z.record(z.unknown()).default({}),
  expiresAt: z.string().datetime(),
  reason: z.string().trim().max(500).optional(),
}).strict();

type CatalogRow = { subject_type: string; subject_id: string; parent_agent_id: string | null; risk_level: string | null; allowed_tools_json: unknown; review_required: boolean | number };
async function readCatalogIndex(): Promise<Map<string, CatalogRow>> {
  const rows: CatalogRow[] = isPg()
    ? (await pg().query("SELECT subject_type,subject_id,parent_agent_id,risk_level,allowed_tools_json,review_required FROM core_catalog_subjects")).rows
    : state.sqlite.prepare("SELECT subject_type,subject_id,parent_agent_id,risk_level,allowed_tools_json,review_required FROM core_catalog_subjects").all() as CatalogRow[];
  return new Map(rows.map(row => [row.subject_type + ":" + row.subject_id, row]));
}
function catalogToolList(row: CatalogRow): string[] {
  const value = typeof row.allowed_tools_json === "string" ? JSON.parse(row.allowed_tools_json) : row.allowed_tools_json;
  return Array.isArray(value) && value.every(item => typeof item === "string") ? value : [];
}
function validateGrantAgainstCatalog(
  input: z.infer<typeof grantSchema>,
  catalog: Map<string, CatalogRow>,
): string | null {
  const agent = catalog.get("agent:" + input.agentId);
  const skill = catalog.get("skill:" + input.skillId);
  const tool = catalog.get("tool:" + input.toolId);
  if (!agent || !skill || !tool) return "unknown_catalog_subject";
  if (skill.parent_agent_id !== input.agentId) return "skill_agent_mismatch";
  if (Boolean(skill.review_required)) return "skill_tool_mapping_requires_review";
  if (!catalogToolList(skill).includes(input.toolId) || !catalogToolList(agent).includes(input.toolId)) return "tool_not_declared_for_skill";
  if (tool.risk_level === "unknown") return "catalog_tool_risk_unclassified";
  const requiredRisk = tool.risk_level === "read_only" ? "read_only" :
    (tool.risk_level === "mutating" || tool.risk_level === "active_external") ? "controlled_write" : null;
  if (!requiredRisk) return "catalog_tool_risk_unclassified";
  if (input.riskLevel !== requiredRisk) return "catalog_tool_risk_mismatch";
  if (requiredRisk === "controlled_write" && !input.approvalRequired) return "high_risk_tool_requires_approval";
  return null;
}

function expiryDate(value: string): Date | null {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const now = Date.now();
  if (date.getTime() <= now || date.getTime() > now + 30 * 24 * 60 * 60_000) return null;
  return date;
}

coreCapabilitiesAdmin.get("/", async (c) => {
  const userId = c.req.query("userId");
  const installationId = c.req.query("installationId");
  if (!userId && !installationId) return c.json({ ok: false, error: "userId_or_installationId_required" }, 400);

  if (isPg()) {
    const result = await pg().query(
      `SELECT id,user_id,installation_id,agent_id,skill_id,tool_id,action,resource,
              risk_level,approval_required,limits_json,expires_at,revoked_at,created_by,reason,created_at
       FROM core_capability_grants
       WHERE ($1::text IS NULL OR user_id=$1)
         AND ($2::text IS NULL OR installation_id=$2)
       ORDER BY created_at DESC`,
      [userId ?? null, installationId ?? null],
    );
    return c.json({ ok: true, grants: result.rows });
  }

  const rows = state.sqlite.prepare(
    `SELECT id,user_id,installation_id,agent_id,skill_id,tool_id,action,resource,
            risk_level,approval_required,limits_json,expires_at,revoked_at,created_by,reason,created_at
     FROM core_capability_grants
     WHERE (? IS NULL OR user_id=?)
       AND (? IS NULL OR installation_id=?)
     ORDER BY created_at DESC`,
  ).all(userId ?? null, userId ?? null, installationId ?? null, installationId ?? null);

  return c.json({
    ok: true,
    grants: rows.map((row: any) => ({
      ...row,
      approval_required: Boolean(row.approval_required),
      limits_json: typeof row.limits_json === "string" ? JSON.parse(row.limits_json) : {},
    })),
  });
});

coreCapabilitiesAdmin.post("/", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = grantSchema.safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const expiresAt = expiryDate(parsed.data.expiresAt);
  if (!expiresAt) return c.json({ ok: false, error: "grant_expiry_must_be_future_and_within_30_days" }, 400);
  const catalog = await readCatalogIndex();
  const catalogError = validateGrantAgainstCatalog(parsed.data, catalog);
  if (catalogError) return c.json({ ok: false, error: catalogError }, 400);

  const id = randomUUID();
  const actor = c.get("user").id;
  const now = new Date();

  if (isPg()) {
    try {
      const result = await tx(async (cx) => {
        const installation = (await cx.query(
          `SELECT id,user_id,status FROM core_installations
           WHERE id=$1 AND user_id=$2 LIMIT 1`,
          [parsed.data.installationId, parsed.data.userId],
        )).rows[0];
        if (!installation || installation.status !== "active") return null;

        const inserted = await cx.query(
          `INSERT INTO core_capability_grants(
             id,user_id,installation_id,agent_id,skill_id,tool_id,action,resource,
             risk_level,approval_required,limits_json,expires_at,created_by,reason,created_at
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,$15)
           RETURNING id,user_id,installation_id,agent_id,skill_id,tool_id,action,resource,
                     risk_level,approval_required,limits_json,expires_at,created_by,reason,created_at`,
          [
            id, parsed.data.userId, parsed.data.installationId, parsed.data.agentId,
            parsed.data.skillId, parsed.data.toolId, parsed.data.action, parsed.data.resource,
            parsed.data.riskLevel, parsed.data.approvalRequired, JSON.stringify(parsed.data.limits),
            expiresAt, actor, parsed.data.reason ?? null, now,
          ],
        );
        await cx.query(
          `INSERT INTO core_capability_events(
             id,grant_id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at
           ) VALUES($1,$2,$3,$4,$5,'granted',$6::jsonb,$7)`,
          [randomUUID(), id, parsed.data.userId, parsed.data.installationId, actor,
           JSON.stringify({ agentId: parsed.data.agentId, skillId: parsed.data.skillId, toolId: parsed.data.toolId }),
           now],
        );
        await cx.query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'core.capability.granted','core_capability_grant',$3,$4::jsonb,$5)`,
          [randomUUID(), actor, id, JSON.stringify({
            userId: parsed.data.userId, installationId: parsed.data.installationId,
            agentId: parsed.data.agentId, skillId: parsed.data.skillId, toolId: parsed.data.toolId,
            action: parsed.data.action, resource: parsed.data.resource,
            riskLevel: parsed.data.riskLevel, approvalRequired: parsed.data.approvalRequired,
            expiresAt: expiresAt.toISOString(),
          }), now],
        );
        return inserted.rows[0];
      });
      if (!result) return c.json({ ok: false, error: "active_installation_not_found" }, 404);
      return c.json({ ok: true, grant: result }, 201);
    } catch {
      return c.json({ ok: false, error: "capability_grant_failed" }, 503);
    }
  }

  try {
    const result = state.sqlite.transaction(() => {
      const installation = state.sqlite.prepare(
        "SELECT id,user_id,status FROM core_installations WHERE id=? AND user_id=? LIMIT 1",
      ).get(parsed.data.installationId, parsed.data.userId) as any;
      if (!installation || installation.status !== "active") return null;

      state.sqlite.prepare(
        `INSERT INTO core_capability_grants(
          id,user_id,installation_id,agent_id,skill_id,tool_id,action,resource,
          risk_level,approval_required,limits_json,expires_at,created_by,reason,created_at
        ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id, parsed.data.userId, parsed.data.installationId, parsed.data.agentId,
        parsed.data.skillId, parsed.data.toolId, parsed.data.action, parsed.data.resource,
        parsed.data.riskLevel, parsed.data.approvalRequired ? 1 : 0, JSON.stringify(parsed.data.limits),
        expiresAt.getTime(), actor, parsed.data.reason ?? null, now.getTime(),
      );
      state.sqlite.prepare(
        `INSERT INTO core_capability_events(
          id,grant_id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at
        ) VALUES(?,?,?,?,?,'granted',?,?)`,
      ).run(
        randomUUID(), id, parsed.data.userId, parsed.data.installationId, actor,
        JSON.stringify({ agentId: parsed.data.agentId, skillId: parsed.data.skillId, toolId: parsed.data.toolId }),
        now.getTime(),
      );
      state.sqlite.prepare(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(
        randomUUID(), actor, "core.capability.granted", "core_capability_grant", id,
        JSON.stringify({
          userId: parsed.data.userId, installationId: parsed.data.installationId,
          agentId: parsed.data.agentId, skillId: parsed.data.skillId, toolId: parsed.data.toolId,
          action: parsed.data.action, resource: parsed.data.resource,
          riskLevel: parsed.data.riskLevel, approvalRequired: parsed.data.approvalRequired,
          expiresAt: expiresAt.toISOString(),
        }),
        now.getTime(),
      );
      return state.sqlite.prepare("SELECT * FROM core_capability_grants WHERE id=?").get(id);
    }).immediate();

    if (!result) return c.json({ ok: false, error: "active_installation_not_found" }, 404);
    return c.json({ ok: true, grant: result }, 201);
  } catch {
    return c.json({ ok: false, error: "capability_grant_failed" }, 503);
  }
});

coreCapabilitiesAdmin.delete("/:grantId", async (c) => {
  const grantId = c.req.param("grantId");
  if (!z.string().uuid().safeParse(grantId).success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const actor = c.get("user").id;
  const now = new Date();

  if (isPg()) {
    const revoked = await tx(async (cx) => {
      const result = await cx.query(
        `UPDATE core_capability_grants
         SET revoked_at=$2
         WHERE id=$1 AND revoked_at IS NULL
         RETURNING id,user_id,installation_id`,
        [grantId, now],
      );
      const row = result.rows[0];
      if (!row) return null;
      await cx.query(
        `INSERT INTO core_capability_events(
          id,grant_id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at
        ) VALUES($1,$2,$3,$4,$5,'revoked',$6::jsonb,$7)`,
        [randomUUID(), grantId, row.user_id, row.installation_id, actor, JSON.stringify({}), now],
      );
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.capability.revoked','core_capability_grant',$3,$4::jsonb,$5)`,
        [randomUUID(), actor, grantId, JSON.stringify({ userId: row.user_id, installationId: row.installation_id }), now],
      );
      return row;
    });
    if (!revoked) return c.json({ ok: false, error: "grant_not_found_or_already_revoked" }, 404);
    return c.json({ ok: true, grantId, status: "revoked" });
  }

  const revoked = state.sqlite.transaction(() => {
    const row = state.sqlite.prepare(
      "SELECT id,user_id,installation_id FROM core_capability_grants WHERE id=? AND revoked_at IS NULL",
    ).get(grantId) as any;
    if (!row) return null;
    const result = state.sqlite.prepare(
      "UPDATE core_capability_grants SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
    ).run(now.getTime(), grantId);
    if (!result.changes) return null;
    state.sqlite.prepare(
      `INSERT INTO core_capability_events(
        id,grant_id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at
      ) VALUES(?,?,?,?,?,'revoked',?,?)`,
    ).run(randomUUID(), grantId, row.user_id, row.installation_id, actor, JSON.stringify({}), now.getTime());
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(
      randomUUID(), actor, "core.capability.revoked", "core_capability_grant", grantId,
      JSON.stringify({ userId: row.user_id, installationId: row.installation_id }), now.getTime(),
    );
    return row;
  }).immediate();

  if (!revoked) return c.json({ ok: false, error: "grant_not_found_or_already_revoked" }, 404);
  return c.json({ ok: true, grantId, status: "revoked" });
});
