import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID, createPrivateKey } from "node:crypto";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { requireAuth, requirePermission, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";

export const coreAdmin = new Hono<Authed>();
coreAdmin.use("*", requireAuth, requirePermission("billing:manage"));

function coreLicenseReleaseReady(): boolean {
  if (process.env.NODE_ENV !== "production") return true;
  if (process.env.AXYRON_CORE_LICENSE_RELEASE_READY !== "true") return false;
  const pem = process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const keyId = process.env.AXYRON_CORE_LICENSE_KEY_ID?.trim();
  if (!pem || !keyId || !/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) return false;
  try {
    return createPrivateKey(pem).asymmetricKeyType === "ed25519";
  } catch {
    return false;
  }
}

coreAdmin.get("/installations", async (c) => {
  const userId = c.req.query("userId")?.trim() || null;
  const status = c.req.query("status")?.trim() || null;
  const limitRaw = Number(c.req.query("limit") ?? 50);
  const offsetRaw = Number(c.req.query("offset") ?? 0);
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.trunc(limitRaw))) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.min(1_000_000, Math.max(0, Math.trunc(offsetRaw))) : 0;
  if (status && !["active", "revoked"].includes(status)) return c.json({ ok: false, error: "invalid_status" }, 400);
  if (userId && userId.length > 128) return c.json({ ok: false, error: "invalid_user_id" }, 400);

  if (isPg()) {
    const result = await pg().query(
      `SELECT id AS installation_id,user_id,subscription_id,device_name,platform,
              core_version,status,created_at,last_seen_at,revoked_at
       FROM core_installations
       WHERE ($1::text IS NULL OR user_id=$1) AND ($2::text IS NULL OR status=$2)
       ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [userId, status, limit, offset],
    );
    const count = await pg().query(
      `SELECT count(*)::int AS total FROM core_installations
       WHERE ($1::text IS NULL OR user_id=$1) AND ($2::text IS NULL OR status=$2)`,
      [userId, status],
    );
    return c.json({ ok: true, installations: result.rows, pagination: { limit, offset, total: Number(count.rows[0]?.total ?? 0) } });
  }

  const rows = state.sqlite.prepare(
    `SELECT id AS installation_id,user_id,subscription_id,device_name,platform,
            core_version,status,created_at,last_seen_at,revoked_at
     FROM core_installations
     WHERE (? IS NULL OR user_id=?) AND (? IS NULL OR status=?)
     ORDER BY created_at DESC LIMIT ? OFFSET ?`,
  ).all(userId, userId, status, status, limit, offset);
  const count = state.sqlite.prepare(
    `SELECT count(*) AS total FROM core_installations
     WHERE (? IS NULL OR user_id=?) AND (? IS NULL OR status=?)`,
  ).get(userId, userId, status, status) as { total?: number };
  return c.json({ ok: true, installations: rows, pagination: { limit, offset, total: Number(count.total ?? 0) } });
});

coreAdmin.get("/plan-entitlements", async (c) => {
  const rows = isPg()
    ? (await pg().query(`SELECT e.plan_id,p.name AS plan_name,e.enabled,e.max_devices,e.offline_grace_hours,e.updated_at
        FROM core_plan_entitlements e JOIN plans p ON p.id=e.plan_id ORDER BY p.name`)).rows
    : state.sqlite.prepare(`SELECT e.plan_id,p.name AS plan_name,e.enabled,e.max_devices,e.offline_grace_hours,e.updated_at
        FROM core_plan_entitlements e JOIN plans p ON p.id=e.plan_id ORDER BY p.name`).all();
  const releaseReady = coreLicenseReleaseReady();
  return c.json({ ok: true, releaseReady, entitlements: rows });
});

coreAdmin.put("/plan-entitlements/:planId", async (c) => {
  const planId = c.req.param("planId");
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    enabled: z.boolean(),
    maxDevices: z.number().int().min(1).max(100),
    offlineGraceHours: z.number().int().min(0).max(720).default(72),
  }).strict().safeParse(body.data);
  if (!parsed.success || !planId || planId.length > 128) return c.json({ ok: false, error: "invalid_input" }, 400);
  if (parsed.data.enabled && !coreLicenseReleaseReady()) return c.json({ ok: false, error: "core_license_release_not_ready" }, 409);
  const now = new Date();
  if (isPg()) {
    const exists = await pg().query("SELECT id FROM plans WHERE id=$1 LIMIT 1", [planId]);
    if (!exists.rowCount) return c.json({ ok: false, error: "plan_not_found" }, 404);
    // The entitlement and its audit row must commit together: an unaudited
    // licensing change is not acceptable for a commercial entitlement.
    const entitlement = await tx(async (cx) => {
      const result = await cx.query(
        `INSERT INTO core_plan_entitlements(plan_id,enabled,max_devices,offline_grace_hours,updated_at)
         VALUES($1,$2,$3,$4,$5)
         ON CONFLICT(plan_id) DO UPDATE SET enabled=EXCLUDED.enabled,max_devices=EXCLUDED.max_devices,
           offline_grace_hours=EXCLUDED.offline_grace_hours,updated_at=EXCLUDED.updated_at
         RETURNING plan_id,enabled,max_devices,offline_grace_hours,updated_at`,
        [planId,parsed.data.enabled,parsed.data.maxDevices,parsed.data.offlineGraceHours,now],
      );
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.entitlement.updated','plan',$3,$4::jsonb,$5)`,
        [randomUUID(),c.get("user").id,planId,JSON.stringify(parsed.data),now],
      );
      return result.rows[0];
    });
    return c.json({ ok: true, entitlement });
  }
  const exists = state.sqlite.prepare("SELECT id FROM plans WHERE id=? LIMIT 1").get(planId);
  if (!exists) return c.json({ ok: false, error: "plan_not_found" }, 404);
  const result = state.sqlite.transaction(() => {
    state.sqlite.prepare(
      `INSERT INTO core_plan_entitlements(plan_id,enabled,max_devices,offline_grace_hours,updated_at)
       VALUES(?,?,?,?,?)
       ON CONFLICT(plan_id) DO UPDATE SET enabled=excluded.enabled,max_devices=excluded.max_devices,
         offline_grace_hours=excluded.offline_grace_hours,updated_at=excluded.updated_at`,
    ).run(planId,parsed.data.enabled ? 1 : 0,parsed.data.maxDevices,parsed.data.offlineGraceHours,Date.now());
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(),c.get("user").id,"core.entitlement.updated","plan",planId,JSON.stringify(parsed.data),Date.now());
    return state.sqlite.prepare("SELECT plan_id,enabled,max_devices,offline_grace_hours,updated_at FROM core_plan_entitlements WHERE plan_id=?").get(planId);
  }).immediate();
  return c.json({ ok: true, entitlement: result });
});
