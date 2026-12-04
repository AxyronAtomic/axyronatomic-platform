import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID, createPrivateKey } from "node:crypto";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { requireAuth, requirePermission, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";

export const coreAdmin = new Hono<Authed>();
const FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";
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
      `SELECT i.id AS installation_id,i.user_id,u.email,i.subscription_id,s.status AS subscription_status,
              p.name AS plan_name,s.current_period_end,i.device_name,i.platform,
              i.core_version,i.status,i.created_at,i.last_seen_at,i.revoked_at
       FROM core_installations i JOIN users u ON u.id=i.user_id
       LEFT JOIN subscriptions s ON s.id=i.subscription_id
       LEFT JOIN plans p ON p.id=s.plan_id
       WHERE ($1::text IS NULL OR i.user_id=$1) AND ($2::text IS NULL OR i.status=$2)
       ORDER BY i.created_at DESC LIMIT $3 OFFSET $4`,
      [userId, status, limit, offset],
    );
    const count = await pg().query(
      `SELECT count(*)::int AS total FROM core_installations i
       WHERE ($1::text IS NULL OR i.user_id=$1) AND ($2::text IS NULL OR i.status=$2)`,
      [userId, status],
    );
    return c.json({ ok: true, installations: result.rows, pagination: { limit, offset, total: Number(count.rows[0]?.total ?? 0) } });
  }

  const rows = state.sqlite.prepare(
    `SELECT i.id AS installation_id,i.user_id,u.email,i.subscription_id,s.status AS subscription_status,
            p.name AS plan_name,s.current_period_end,i.device_name,i.platform,
            i.core_version,i.status,i.created_at,i.last_seen_at,i.revoked_at
     FROM core_installations i JOIN users u ON u.id=i.user_id
     LEFT JOIN subscriptions s ON s.id=i.subscription_id
     LEFT JOIN plans p ON p.id=s.plan_id
     WHERE (? IS NULL OR i.user_id=?) AND (? IS NULL OR i.status=?)
     ORDER BY i.created_at DESC LIMIT ? OFFSET ?`,
  ).all(userId, userId, status, status, limit, offset);
  const count = state.sqlite.prepare(
    `SELECT count(*) AS total FROM core_installations
     WHERE (? IS NULL OR user_id=?) AND (? IS NULL OR status=?)`,
  ).get(userId, userId, status, status) as { total?: number };
  return c.json({ ok: true, installations: rows, pagination: { limit, offset, total: Number(count.total ?? 0) } });
});

coreAdmin.delete("/installations/:installationId", async (c) => {
  const installationId = c.req.param("installationId");
  if (!installationId || installationId.length > 128) return c.json({ ok: false, error: "invalid_installation_id" }, 400);
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({ reason: z.string().trim().min(3).max(500) }).strict().safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "revocation_reason_required" }, 400);
  const actor = c.get("user").id;
  const now = new Date();
  const meta = { reason: parsed.data.reason, source: "admin" };
  if (isPg()) {
    const result = await tx(async (cx) => {
      const updated = await cx.query(
        "UPDATE core_installations SET status='revoked',revoked_at=$2,revocation_source='admin' WHERE id=$1 AND status='active' RETURNING id,user_id",
        [installationId, now],
      );
      if (!updated.rowCount) return null;
      const grants = await cx.query(
        "UPDATE core_capability_grants SET revoked_at=$2 WHERE installation_id=$1 AND revoked_at IS NULL RETURNING id",
        [installationId, now],
      );
      const leases = await cx.query(
        "UPDATE core_license_leases SET revoked_at=$2,revoked_by=$3,revoke_reason=$4 WHERE installation_id=$1 AND revoked_at IS NULL RETURNING id",
        [installationId, now, actor, parsed.data.reason],
      );
      await cx.query(
        "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'core.installation.admin_revoked','core_installation',$3,$4::jsonb,$5)",
        [randomUUID(), actor, installationId, JSON.stringify({ ...meta, userId: updated.rows[0].user_id, revokedGrantCount: grants.rowCount, revokedLeaseCount: leases.rowCount }), now],
      );
      await cx.query(
        "INSERT INTO core_capability_events(id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at) VALUES($1,$2,$3,$4,'revoked',$5::jsonb,$6)",
        [randomUUID(), updated.rows[0].user_id, installationId, actor, JSON.stringify(meta), now],
      );
      return { userId: updated.rows[0].user_id, revokedGrantCount: grants.rowCount };
    });
    if (!result) return c.json({ ok: false, error: "active_installation_not_found" }, 404);
    return c.json({ ok: true, installationId, status: "revoked", ...result });
  }
  const result = state.sqlite.transaction(() => {
    const updated = state.sqlite.prepare(
      "UPDATE core_installations SET status='revoked',revoked_at=?,revocation_source='admin' WHERE id=? AND status='active'",
    ).run(now.getTime(), installationId);
    if (!updated.changes) return null;
    const row = state.sqlite.prepare("SELECT user_id FROM core_installations WHERE id=?").get(installationId) as { user_id: string };
    const grants = state.sqlite.prepare(
      "UPDATE core_capability_grants SET revoked_at=? WHERE installation_id=? AND revoked_at IS NULL",
    ).run(now.getTime(), installationId);
    const leases = state.sqlite.prepare(
      "UPDATE core_license_leases SET revoked_at=?,revoked_by=?,revoke_reason=? WHERE installation_id=? AND revoked_at IS NULL",
    ).run(now.getTime(), actor, parsed.data.reason, installationId);
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), actor, "core.installation.admin_revoked", "core_installation", installationId,
      JSON.stringify({ ...meta, userId: row.user_id, revokedGrantCount: grants.changes, revokedLeaseCount: leases.changes }), now.getTime());
    state.sqlite.prepare(
      "INSERT INTO core_capability_events(id,user_id,installation_id,actor_user_id,event_type,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), row.user_id, installationId, actor, "revoked", JSON.stringify(meta), now.getTime());
    return { userId: row.user_id, revokedGrantCount: grants.changes };
  }).immediate();
  if (!result) return c.json({ ok: false, error: "active_installation_not_found" }, 404);
  return c.json({ ok: true, installationId, status: "revoked", ...result });
});

coreAdmin.get("/leases", async (c) => {
  const limitRaw = Number(c.req.query("limit") ?? 50);
  const offsetRaw = Number(c.req.query("offset") ?? 0);
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.trunc(limitRaw))) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.min(1_000_000, Math.max(0, Math.trunc(offsetRaw))) : 0;
  const status = c.req.query("status")?.trim() || null;
  const q = c.req.query("q")?.trim() || null;
  if (status && !["active","revoked","expired","inactive"].includes(status)) return c.json({ ok: false, error: "invalid_status" }, 400);
  if (q && q.length > 160) return c.json({ ok: false, error: "invalid_filter" }, 400);
  if (isPg()) {
    const rows = await pg().query(
      `SELECT l.id,l.jti,l.user_id,u.email,l.installation_id,i.device_name,l.subscription_id,
              p.name AS plan_name,l.key_id,l.issued_at,l.expires_at,l.offline_until,l.revoked_at,
              l.revoke_reason,actor.email AS revoked_by_email,
              CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
                   WHEN l.expires_at <= now() THEN 'expired'
                   WHEN i.status <> 'active' OR s.status IS DISTINCT FROM 'active' OR s.current_period_end <= now()
                        OR e.enabled IS DISTINCT FROM true OR EXISTS (
                          SELECT 1 FROM subscription_period_revocations r
                          WHERE r.subscription_id=l.subscription_id AND now()>=r.period_start AND now()<r.period_end
                        ) THEN 'inactive'
                   ELSE 'active' END AS status
       FROM core_license_leases l
       JOIN users u ON u.id=l.user_id
       JOIN core_installations i ON i.id=l.installation_id
       JOIN plans p ON p.id=l.plan_id
       LEFT JOIN subscriptions s ON s.id=l.subscription_id
       LEFT JOIN core_plan_entitlements e ON e.plan_id=l.plan_id
       LEFT JOIN users actor ON actor.id=l.revoked_by
       WHERE ($1::text IS NULL OR
         CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
              WHEN l.expires_at <= now() THEN 'expired'
              WHEN i.status <> 'active' OR s.status IS DISTINCT FROM 'active' OR s.current_period_end <= now()
                   OR e.enabled IS DISTINCT FROM true OR EXISTS (
                     SELECT 1 FROM subscription_period_revocations r
                     WHERE r.subscription_id=l.subscription_id AND now()>=r.period_start AND now()<r.period_end
                   ) THEN 'inactive'
              ELSE 'active' END = $1)
         AND ($2::text IS NULL OR l.user_id ILIKE '%'||$2||'%' OR u.email ILIKE '%'||$2||'%' OR l.installation_id ILIKE '%'||$2||'%' OR l.jti ILIKE '%'||$2||'%')
       ORDER BY l.issued_at DESC,l.id DESC LIMIT $3 OFFSET $4`,
      [status,q,limit,offset],
    );
    const count = await pg().query(
      `SELECT count(*)::int AS total FROM core_license_leases l
       JOIN users u ON u.id=l.user_id
       JOIN core_installations i ON i.id=l.installation_id
       LEFT JOIN subscriptions s ON s.id=l.subscription_id
       LEFT JOIN core_plan_entitlements e ON e.plan_id=l.plan_id
       WHERE ($1::text IS NULL OR
         CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
              WHEN l.expires_at <= now() THEN 'expired'
              WHEN i.status <> 'active' OR s.status IS DISTINCT FROM 'active' OR s.current_period_end <= now()
                   OR e.enabled IS DISTINCT FROM true OR EXISTS (
                     SELECT 1 FROM subscription_period_revocations r
                     WHERE r.subscription_id=l.subscription_id AND now()>=r.period_start AND now()<r.period_end
                   ) THEN 'inactive'
              ELSE 'active' END = $1)
         AND ($2::text IS NULL OR l.user_id ILIKE '%'||$2||'%' OR u.email ILIKE '%'||$2||'%' OR l.installation_id ILIKE '%'||$2||'%' OR l.jti ILIKE '%'||$2||'%')`,
      [status,q],
    );
    return c.json({ ok: true, leases: rows.rows, pagination: { limit, offset, total: Number(count.rows[0]?.total ?? 0) } });
  }
  const rows = state.sqlite.prepare(
    `SELECT l.id,l.jti,l.user_id,u.email,l.installation_id,i.device_name,l.subscription_id,
            p.name AS plan_name,l.key_id,l.issued_at,l.expires_at,l.offline_until,l.revoked_at,
            l.revoke_reason,actor.email AS revoked_by_email,
            CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
                 WHEN l.expires_at <= ? THEN 'expired'
                 WHEN i.status <> 'active' OR s.status IS NOT 'active' OR s.current_period_end <= ?
                      OR COALESCE(e.enabled,0) <> 1 OR EXISTS (
                        SELECT 1 FROM subscription_period_revocations r
                        WHERE r.subscription_id=l.subscription_id AND ? >= r.period_start AND ? < r.period_end
                      ) THEN 'inactive'
                 ELSE 'active' END AS status
     FROM core_license_leases l JOIN users u ON u.id=l.user_id
     JOIN core_installations i ON i.id=l.installation_id JOIN plans p ON p.id=l.plan_id
     LEFT JOIN subscriptions s ON s.id=l.subscription_id
     LEFT JOIN core_plan_entitlements e ON e.plan_id=l.plan_id
     LEFT JOIN users actor ON actor.id=l.revoked_by
     WHERE (? IS NULL OR CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
              WHEN l.expires_at <= ? THEN 'expired'
              WHEN i.status <> 'active' OR s.status IS NOT 'active' OR s.current_period_end <= ?
                   OR COALESCE(e.enabled,0) <> 1 OR EXISTS (
                     SELECT 1 FROM subscription_period_revocations r
                     WHERE r.subscription_id=l.subscription_id AND ? >= r.period_start AND ? < r.period_end
                   ) THEN 'inactive'
              ELSE 'active' END = ?)
       AND (? IS NULL OR l.user_id LIKE '%'||?||'%' OR u.email LIKE '%'||?||'%' OR l.installation_id LIKE '%'||?||'%' OR l.jti LIKE '%'||?||'%')
     ORDER BY l.issued_at DESC,l.id DESC LIMIT ? OFFSET ?`,
  ).all(Math.floor(Date.now()/1000),Date.now(),Date.now(),Date.now(),status,Math.floor(Date.now()/1000),Date.now(),Date.now(),Date.now(),status,q,q,q,q,q,limit,offset);
  const count = state.sqlite.prepare(
    `SELECT count(*) AS total FROM core_license_leases l JOIN users u ON u.id=l.user_id
     LEFT JOIN core_installations i ON i.id=l.installation_id
     LEFT JOIN subscriptions s ON s.id=l.subscription_id
     LEFT JOIN core_plan_entitlements e ON e.plan_id=l.plan_id
     WHERE (? IS NULL OR CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked'
              WHEN l.expires_at <= ? THEN 'expired'
              WHEN i.status <> 'active' OR s.status IS NOT 'active' OR s.current_period_end <= ?
                   OR COALESCE(e.enabled,0) <> 1 OR EXISTS (
                     SELECT 1 FROM subscription_period_revocations r
                     WHERE r.subscription_id=l.subscription_id AND ? >= r.period_start AND ? < r.period_end
                   ) THEN 'inactive'
              ELSE 'active' END = ?)
       AND (? IS NULL OR l.user_id LIKE '%'||?||'%' OR u.email LIKE '%'||?||'%' OR l.installation_id LIKE '%'||?||'%' OR l.jti LIKE '%'||?||'%')`,
  ).get(status,Math.floor(Date.now()/1000),Date.now(),Date.now(),Date.now(),status,q,q,q,q,q) as { total?: number };
  return c.json({ ok: true, leases: rows, pagination: { limit, offset, total: Number(count.total ?? 0) } });
});

coreAdmin.post("/leases/:leaseId/revoke", async (c) => {
  const leaseId = c.req.param("leaseId");
  if (!z.string().uuid().safeParse(leaseId).success) return c.json({ ok: false, error: "invalid_lease_id" }, 400);
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({ reason: z.string().trim().min(3).max(500) }).strict().safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "revocation_reason_required" }, 400);
  const actor = c.get("user").id;
  const now = new Date();
  if (isPg()) {
    const result = await tx(async (cx) => {
      const row = (await cx.query(
        `UPDATE core_license_leases SET revoked_at=$2,revoked_by=$3,revoke_reason=$4
         WHERE id=$1 AND revoked_at IS NULL AND expires_at>$2 RETURNING id,user_id,installation_id`,
        [leaseId,now,actor,parsed.data.reason],
      )).rows[0];
      if (!row) return null;
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.lease.revoked','core_license_lease',$3,$4::jsonb,$5)`,
        [randomUUID(),actor,leaseId,JSON.stringify({reason:parsed.data.reason,userId:row.user_id,installationId:row.installation_id}),now],
      );
      return row;
    });
    if (!result) return c.json({ ok: false, error: "active_lease_not_found" }, 404);
    return c.json({ ok: true, leaseId, status: "revoked" });
  }
  const result = state.sqlite.transaction(() => {
    const row = state.sqlite.prepare(
      `UPDATE core_license_leases SET revoked_at=?,revoked_by=?,revoke_reason=?
       WHERE id=? AND revoked_at IS NULL AND expires_at>? RETURNING id,user_id,installation_id`,
    ).get(now.getTime(),actor,parsed.data.reason,leaseId,Math.floor(now.getTime()/1000)) as any;
    if (!row) return null;
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(),actor,"core.lease.revoked","core_license_lease",leaseId,
      JSON.stringify({reason:parsed.data.reason,userId:row.user_id,installationId:row.installation_id}),now.getTime());
    return row;
  }).immediate();
  if (!result) return c.json({ ok: false, error: "active_lease_not_found" }, 404);
  return c.json({ ok: true, leaseId, status: "revoked" });
});

coreAdmin.post("/installations/:installationId/restore", async (c) => {
  const installationId = c.req.param("installationId");
  if (!z.string().uuid().safeParse(installationId).success) return c.json({ ok: false, error: "invalid_installation_id" }, 400);
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({ reason: z.string().trim().min(3).max(500) }).strict().safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "restore_reason_required" }, 400);
  const actor = c.get("user").id;
  const now = new Date();
  if (isPg()) {
    const result = await tx(async (cx) => {
      const owner = (await cx.query(
        "SELECT user_id FROM core_installations WHERE id=$1",
        [installationId],
      )).rows[0];
      if (!owner) return { error: "revoked_installation_not_found" as const };
      // Keep the same owner-before-installation lock order as device registration.
      await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [owner.user_id]);
      const initial = (await cx.query(
        "SELECT id,user_id,status,revocation_source FROM core_installations WHERE id=$1 FOR UPDATE",
        [installationId],
      )).rows[0];
      if (!initial || initial.status !== "revoked") return { error: "revoked_installation_not_found" as const };
      const entitlement = (await cx.query(
        `SELECT s.id AS subscription_id,e.max_devices
         FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=true
         WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end > now()
           AND s.plan_id<>$2
           AND NOT EXISTS (
             SELECT 1 FROM subscription_period_revocations r
             WHERE r.subscription_id=s.id AND now()>=r.period_start AND now()<r.period_end
           )
         ORDER BY s.current_period_end DESC LIMIT 1`,
        [initial.user_id,FREE_PLAN_ID],
      )).rows[0];
      if (!entitlement) return { error: "active_core_subscription_required" as const };
      const count = await cx.query(
        "SELECT count(*)::int AS count FROM core_installations WHERE user_id=$1 AND status='active'",
        [initial.user_id],
      );
      if (Number(count.rows[0]?.count ?? 0) >= Number(entitlement.max_devices)) return { error: "device_limit_reached" as const };
      const restored = await cx.query(
        `UPDATE core_installations SET status='active',subscription_id=$2,revoked_at=NULL,
           revocation_source='none',last_seen_at=$3
         WHERE id=$1 AND status='revoked'
         RETURNING id,user_id,device_id`,
        [installationId,entitlement.subscription_id,now],
      );
      if (!restored.rowCount) return { error: "revoked_installation_not_found" as const };
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.installation.admin_restored','core_installation',$3,$4::jsonb,$5)`,
        [randomUUID(),actor,installationId,JSON.stringify({reason:parsed.data.reason,userId:initial.user_id,revocationSource:initial.revocation_source}),now],
      );
      return { userId: initial.user_id, subscriptionId: entitlement.subscription_id };
    });
    if ("error" in result) {
      const status = result.error === "revoked_installation_not_found" ? 404 : result.error === "device_limit_reached" ? 409 : 403;
      return c.json({ ok: false, error: result.error }, status);
    }
    return c.json({ ok: true, installationId, status: "active", ...result, requiresNewLease: true });
  }
  const result = state.sqlite.transaction(() => {
    const initial = state.sqlite.prepare(
      "SELECT id,user_id,status,revocation_source FROM core_installations WHERE id=?",
    ).get(installationId) as any;
    if (!initial || initial.status !== "revoked") return { error: "revoked_installation_not_found" as const };
    const entitlement = state.sqlite.prepare(
      `SELECT s.id AS subscription_id,e.max_devices
       FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=1
       WHERE s.user_id=? AND s.status='active' AND s.current_period_end > ?
         AND s.plan_id<>?
         AND NOT EXISTS (
           SELECT 1 FROM subscription_period_revocations r
           WHERE r.subscription_id=s.id AND ? >= r.period_start AND ? < r.period_end
         )
       ORDER BY s.current_period_end DESC LIMIT 1`,
    ).get(initial.user_id,now.getTime(),FREE_PLAN_ID,now.getTime(),now.getTime()) as any;
    if (!entitlement) return { error: "active_core_subscription_required" as const };
    const count = state.sqlite.prepare(
      "SELECT count(*) AS count FROM core_installations WHERE user_id=? AND status='active'",
    ).get(initial.user_id) as any;
    if (Number(count.count) >= Number(entitlement.max_devices)) return { error: "device_limit_reached" as const };
    const restored = state.sqlite.prepare(
      `UPDATE core_installations SET status='active',subscription_id=?,revoked_at=NULL,
         revocation_source='none',last_seen_at=?
       WHERE id=? AND status='revoked'`,
    ).run(entitlement.subscription_id,now.getTime(),installationId);
    if (!restored.changes) return { error: "revoked_installation_not_found" as const };
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(),actor,"core.installation.admin_restored","core_installation",installationId,
      JSON.stringify({reason:parsed.data.reason,userId:initial.user_id,revocationSource:initial.revocation_source}),now.getTime());
    return { userId: initial.user_id, subscriptionId: entitlement.subscription_id };
  }).immediate();
  if ("error" in result) {
    const status = result.error === "revoked_installation_not_found" ? 404 : result.error === "device_limit_reached" ? 409 : 403;
    return c.json({ ok: false, error: result.error }, status);
  }
  return c.json({ ok: true, installationId, status: "active", ...result, requiresNewLease: true });
});

coreAdmin.get("/audit", async (c) => {
  const limitRaw = Number(c.req.query("limit") ?? 50);
  const offsetRaw = Number(c.req.query("offset") ?? 0);
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.trunc(limitRaw))) : 50;
  const offset = Number.isFinite(offsetRaw) ? Math.min(1_000_000, Math.max(0, Math.trunc(offsetRaw))) : 0;
  const action = c.req.query("action")?.trim() || null;
  const q = c.req.query("q")?.trim() || null;
  if ((action && action.length > 120) || (q && q.length > 160)) return c.json({ ok: false, error: "invalid_filter" }, 400);
  if (isPg()) {
    const params = [limit, offset, action, q];
    const result = await pg().query(
      `SELECT a.id,a.action,a.target_type,a.target_id,a.meta_json,a.created_at,
              actor.email AS actor_email,target.email AS target_email
       FROM audit_log a
       LEFT JOIN users actor ON actor.id=a.actor_user_id
       LEFT JOIN users target ON a.target_type='user' AND target.id=a.target_id
       WHERE a.action LIKE 'core.%'
         AND ($3::text IS NULL OR a.action=$3)
         AND ($4::text IS NULL OR a.action ILIKE '%' || $4 || '%' OR a.target_id ILIKE '%' || $4 || '%' OR COALESCE(actor.email,'') ILIKE '%' || $4 || '%' OR COALESCE(target.email,'') ILIKE '%' || $4 || '%')
       ORDER BY a.created_at DESC,a.id DESC LIMIT $1 OFFSET $2`,
      params,
    );
    const count = await pg().query(
      `SELECT count(*)::int AS total FROM audit_log a
       LEFT JOIN users actor ON actor.id=a.actor_user_id
       LEFT JOIN users target ON a.target_type='user' AND target.id=a.target_id
       WHERE a.action LIKE 'core.%'
         AND ($1::text IS NULL OR a.action=$1)
         AND ($2::text IS NULL OR a.action ILIKE '%' || $2 || '%' OR a.target_id ILIKE '%' || $2 || '%' OR COALESCE(actor.email,'') ILIKE '%' || $2 || '%' OR COALESCE(target.email,'') ILIKE '%' || $2 || '%')`,
      [action, q],
    );
    return c.json({ ok: true, items: result.rows, pagination: { limit, offset, total: Number(count.rows[0]?.total ?? 0) } });
  }
  const rows = state.sqlite.prepare(
    `SELECT a.id,a.action,a.target_type AS target_type,a.target_id AS target_id,
            a.meta_json AS meta_json,a.created_at AS created_at,
            actor.email AS actor_email,target.email AS target_email
     FROM audit_log a
     LEFT JOIN users actor ON actor.id=a.actor_user_id
     LEFT JOIN users target ON a.target_type='user' AND target.id=a.target_id
     WHERE a.action LIKE 'core.%'
       AND (? IS NULL OR a.action=?)
       AND (? IS NULL OR a.action LIKE '%' || ? || '%' OR a.target_id LIKE '%' || ? || '%' OR COALESCE(actor.email,'') LIKE '%' || ? || '%' OR COALESCE(target.email,'') LIKE '%' || ? || '%')
     ORDER BY a.created_at DESC,a.id DESC LIMIT ? OFFSET ?`,
  ).all(action, action, q, q, q, q, q, limit, offset);
  const count = state.sqlite.prepare(
    `SELECT count(*) AS total FROM audit_log a
     LEFT JOIN users actor ON actor.id=a.actor_user_id
     LEFT JOIN users target ON a.target_type='user' AND target.id=a.target_id
     WHERE a.action LIKE 'core.%'
       AND (? IS NULL OR a.action=?)
       AND (? IS NULL OR a.action LIKE '%' || ? || '%' OR a.target_id LIKE '%' || ? || '%' OR COALESCE(actor.email,'') LIKE '%' || ? || '%' OR COALESCE(target.email,'') LIKE '%' || ? || '%')`,
  ).get(action, action, q, q, q, q, q) as { total?: number };
  return c.json({ ok: true, items: rows, pagination: { limit, offset, total: Number(count.total ?? 0) } });
});

coreAdmin.get("/plan-entitlements", async (c) => {
  const rows = isPg()
    ? (await pg().query(`SELECT p.id AS plan_id,p.name AS plan_name,
          COALESCE(e.enabled,FALSE) AS enabled,
          COALESCE(e.max_devices,1) AS max_devices,
          COALESCE(e.offline_grace_hours,0) AS offline_grace_hours,
          e.updated_at
        FROM plans p LEFT JOIN core_plan_entitlements e ON e.plan_id=p.id
        ORDER BY p.name`)).rows
    : state.sqlite.prepare(`SELECT p.id AS plan_id,p.name AS plan_name,
        COALESCE(e.enabled,0) AS enabled,
        COALESCE(e.max_devices,1) AS max_devices,
        COALESCE(e.offline_grace_hours,0) AS offline_grace_hours,
        e.updated_at
        FROM plans p LEFT JOIN core_plan_entitlements e ON e.plan_id=p.id ORDER BY p.name`).all();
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
  if (planId === FREE_PLAN_ID && parsed.data.enabled) return c.json({ ok: false, error: "free_plan_core_forbidden" }, 409);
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


type CoreCatalogSubject = {
  subject_type: string; subject_id: string; name: string; parent_agent_id: string | null;
  domain: string | null; risk_level: string | null; allowed_tools_json: unknown; review_required: boolean | number;
  source_version: string;
};
async function loadCoreCatalog(): Promise<Map<string, CoreCatalogSubject>> {
  const rows: CoreCatalogSubject[] = isPg()
    ? (await pg().query(`SELECT subject_type,subject_id,name,parent_agent_id,domain,risk_level,
        allowed_tools_json,review_required,source_version FROM core_catalog_subjects`)).rows
    : state.sqlite.prepare(`SELECT subject_type,subject_id,name,parent_agent_id,domain,risk_level,
        allowed_tools_json,review_required,source_version FROM core_catalog_subjects`).all() as CoreCatalogSubject[];
  return new Map(rows.map(row => [row.subject_type + ":" + row.subject_id, row]));
}
function validateCoreCatalogRules(
  rules: Array<{ subjectType: string; subjectId: string; accessLevel: string; enabled: boolean }>,
  catalog: Map<string, CoreCatalogSubject>,
): string | null {
  for (const rule of rules) {
    const subject = catalog.get(rule.subjectType + ":" + rule.subjectId);
    if (!subject) return "unknown_catalog_subject";
    if (!rule.enabled || rule.accessLevel === "none") continue;
    if (rule.subjectType === "skill" && Boolean(subject.review_required)) return "skill_tool_mapping_requires_review";
    if (rule.subjectType !== "tool") continue;
    if (subject.risk_level === "unknown") return "catalog_tool_risk_unclassified";
    if (subject.risk_level === "read_only" && rule.accessLevel === "controlled") return "catalog_tool_risk_ceiling_exceeded";
  }
  return null;
}

coreAdmin.get("/catalog", async (c) => {
  const subjectType = c.req.query("type")?.trim() || null;
  const parentAgentId = c.req.query("agentId")?.trim() || null;
  const query = c.req.query("q")?.trim().toLowerCase() || null;
  if (subjectType && !["agent", "skill", "tool"].includes(subjectType)) return c.json({ ok: false, error: "invalid_catalog_type" }, 400);
  const catalog = await loadCoreCatalog();
  const items = [...catalog.values()].filter(row =>
    (!subjectType || row.subject_type === subjectType) &&
    (!parentAgentId || row.parent_agent_id === parentAgentId) &&
    (!query || row.subject_id.toLowerCase().includes(query) || row.name.toLowerCase().includes(query))
  ).sort((a,b) => a.subject_type.localeCompare(b.subject_type) || a.subject_id.localeCompare(b.subject_id));
  return c.json({ ok: true, sourceVersion: [...catalog.values()][0]?.source_version ?? null, counts: {
    agents: [...catalog.values()].filter(x => x.subject_type === "agent").length,
    skills: [...catalog.values()].filter(x => x.subject_type === "skill").length,
    tools: [...catalog.values()].filter(x => x.subject_type === "tool").length,
  }, items: items.slice(0, 1000).map(row => ({
    subjectType: row.subject_type, subjectId: row.subject_id, name: row.name,
    parentAgentId: row.parent_agent_id, domain: row.domain, riskLevel: row.risk_level,
    allowedTools: typeof row.allowed_tools_json === "string" ? JSON.parse(row.allowed_tools_json) : row.allowed_tools_json,
    reviewRequired: Boolean(row.review_required),
  })) });
});

const corePolicyAccessLevel = z.enum(["none", "read", "execute", "controlled"]);
const corePolicyCapabilitySchema = z.object({
  subjectType: z.enum(["agent", "tool", "skill"]),
  subjectId: z.string().trim().min(1).max(160),
  accessLevel: corePolicyAccessLevel,
  enabled: z.boolean().default(true),
}).strict();
const corePolicyLimitsSchema = z.object({
  period: z.enum(["day", "week", "month"]).default("month"),
  maxInstallations: z.number().int().min(0).max(100).default(0),
  maxActiveDevices: z.number().int().min(0).max(100).default(0),
  executionsPerPeriod: z.number().int().min(0).max(1000000000).default(0),
  requestsPerPeriod: z.number().int().min(0).max(1000000000).default(0),
  creditsPerPeriod: z.number().int().min(0).max(1000000000).default(0),
  modelCostUsdPerPeriod: z.number().finite().min(0).max(1000000000).default(0),
  storageBytes: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0),
  logRetentionDays: z.number().int().min(0).max(36500).default(0),
  maxConcurrentExecutions: z.number().int().min(0).max(100000).default(0),
  advancedSecurityFeatures: z.array(z.string().trim().min(1).max(100)).max(100).default([]),
}).strict();

coreAdmin.get("/plan-policies/:planId", async (c) => {
  const planId = c.req.param("planId");
  if (!planId || planId.length > 128) return c.json({ ok: false, error: "invalid_plan_id" }, 400);
  if (isPg()) {
    const plan = await pg().query("SELECT id,name FROM plans WHERE id=$1 LIMIT 1", [planId]);
    if (!plan.rowCount) return c.json({ ok: false, error: "plan_not_found" }, 404);
    const [rules, limits] = await Promise.all([
      pg().query(
        "SELECT subject_type,subject_id,access_level,enabled,updated_at FROM core_plan_capability_rules WHERE plan_id=$1 ORDER BY subject_type,subject_id",
        [planId],
      ),
      pg().query("SELECT limits_json,updated_at FROM core_plan_limits WHERE plan_id=$1 LIMIT 1", [planId]),
    ]);
    return c.json({
      ok: true, plan: plan.rows[0],
      capabilities: rules.rows.map((row: any) => ({ subjectType: row.subject_type, subjectId: row.subject_id, accessLevel: row.access_level, enabled: row.enabled })),
      limits: limits.rows[0]?.limits_json ?? {},
      updatedAt: limits.rows[0]?.updated_at ?? null,
    });
  }
  const plan = state.sqlite.prepare("SELECT id,name FROM plans WHERE id=? LIMIT 1").get(planId) as any;
  if (!plan) return c.json({ ok: false, error: "plan_not_found" }, 404);
  const rules = state.sqlite.prepare(
    "SELECT subject_type,subject_id,access_level,enabled,updated_at FROM core_plan_capability_rules WHERE plan_id=? ORDER BY subject_type,subject_id",
  ).all(planId) as any[];
  const limits = state.sqlite.prepare("SELECT limits_json,updated_at FROM core_plan_limits WHERE plan_id=? LIMIT 1").get(planId) as any;
  return c.json({
    ok: true, plan,
    capabilities: rules.map(row => ({ subjectType: row.subject_type, subjectId: row.subject_id, accessLevel: row.access_level, enabled: Boolean(row.enabled) })),
    limits: limits?.limits_json ? JSON.parse(limits.limits_json) : {},
    updatedAt: limits?.updated_at ?? null,
  });
});

coreAdmin.put("/plan-policies/:planId", async (c) => {
  const planId = c.req.param("planId");
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    capabilities: z.array(corePolicyCapabilitySchema).max(1000),
    limits: corePolicyLimitsSchema,
    reason: z.string().trim().min(1).max(500),
  }).strict().safeParse(body.data);
  if (!parsed.success || !planId || planId.length > 128) return c.json({ ok: false, error: "invalid_input" }, 400);
  if (planId === FREE_PLAN_ID && parsed.data.capabilities.length > 0) return c.json({ ok: false, error: "free_plan_core_forbidden" }, 409);
  const catalog = await loadCoreCatalog();
  const catalogError = validateCoreCatalogRules(parsed.data.capabilities, catalog);
  if (catalogError) return c.json({ ok: false, error: catalogError }, 400);
  const seen = new Set<string>();
  for (const rule of parsed.data.capabilities) {
    const key = rule.subjectType + ":" + rule.subjectId;
    if (seen.has(key)) return c.json({ ok: false, error: "duplicate_capability_rule" }, 400);
    seen.add(key);
  }
  const actor = c.get("user").id;
  const now = new Date();
  const limitsJson = JSON.stringify(parsed.data.limits);
  const auditMeta = {
    reason: parsed.data.reason,
    capabilityRuleCount: parsed.data.capabilities.length,
    limits: parsed.data.limits,
  };

  if (isPg()) {
    const exists = await pg().query("SELECT id FROM plans WHERE id=$1 LIMIT 1", [planId]);
    if (!exists.rowCount) return c.json({ ok: false, error: "plan_not_found" }, 404);
    const saved = await tx(async (cx) => {
      await cx.query("DELETE FROM core_plan_capability_rules WHERE plan_id=$1", [planId]);
      for (const rule of parsed.data.capabilities) {
        await cx.query(
          `INSERT INTO core_plan_capability_rules(plan_id,subject_type,subject_id,access_level,enabled,updated_at)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [planId, rule.subjectType, rule.subjectId, rule.accessLevel, rule.enabled, now],
        );
      }
      await cx.query(
        `INSERT INTO core_plan_limits(plan_id,limits_json,updated_at) VALUES($1,$2::jsonb,$3)
         ON CONFLICT(plan_id) DO UPDATE SET limits_json=EXCLUDED.limits_json,updated_at=EXCLUDED.updated_at`,
        [planId, limitsJson, now],
      );
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.plan_policy.updated','plan',$3,$4::jsonb,$5)`,
        [randomUUID(), actor, planId, JSON.stringify(auditMeta), now],
      );
      return true;
    });
    return c.json({ ok: true, planId, saved, capabilityRuleCount: parsed.data.capabilities.length });
  }

  const exists = state.sqlite.prepare("SELECT id FROM plans WHERE id=? LIMIT 1").get(planId);
  if (!exists) return c.json({ ok: false, error: "plan_not_found" }, 404);
  state.sqlite.transaction(() => {
    state.sqlite.prepare("DELETE FROM core_plan_capability_rules WHERE plan_id=?").run(planId);
    const insertRule = state.sqlite.prepare(
      `INSERT INTO core_plan_capability_rules(plan_id,subject_type,subject_id,access_level,enabled,updated_at)
       VALUES(?,?,?,?,?,?)`,
    );
    for (const rule of parsed.data.capabilities) {
      insertRule.run(planId, rule.subjectType, rule.subjectId, rule.accessLevel, rule.enabled ? 1 : 0, now.getTime());
    }
    state.sqlite.prepare(
      `INSERT INTO core_plan_limits(plan_id,limits_json,updated_at) VALUES(?,?,?)
       ON CONFLICT(plan_id) DO UPDATE SET limits_json=excluded.limits_json,updated_at=excluded.updated_at`,
    ).run(planId, limitsJson, now.getTime());
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), actor, "core.plan_policy.updated", "plan", planId, JSON.stringify(auditMeta), now.getTime());
  }).immediate();
  return c.json({ ok: true, planId, saved: true, capabilityRuleCount: parsed.data.capabilities.length });
});


coreAdmin.get("/user-policies/:userId", async (c) => {
  const userId = c.req.param("userId");
  if (!userId || userId.length > 128) return c.json({ ok: false, error: "invalid_user_id" }, 400);
  if (isPg()) {
    const user = await pg().query("SELECT id,email FROM users WHERE id=$1 LIMIT 1", [userId]);
    if (!user.rowCount) return c.json({ ok: false, error: "user_not_found" }, 404);
    const [rules, limits] = await Promise.all([
      pg().query(
        `SELECT subject_type,subject_id,access_level,enabled,expires_at,reason,created_by,updated_at
         FROM core_user_capability_overrides WHERE user_id=$1 ORDER BY subject_type,subject_id`,
        [userId],
      ),
      pg().query(
        "SELECT limits_json,expires_at,reason,created_by,updated_at FROM core_user_limit_overrides WHERE user_id=$1 LIMIT 1",
        [userId],
      ),
    ]);
    return c.json({
      ok: true, user: user.rows[0],
      capabilities: rules.rows.map((row: any) => ({
        subjectType: row.subject_type, subjectId: row.subject_id, accessLevel: row.access_level,
        enabled: row.enabled, expiresAt: row.expires_at, reason: row.reason, createdBy: row.created_by,
      })),
      limits: limits.rows[0]?.limits_json ?? null,
      limitOverride: limits.rows[0] ? {
        expiresAt: limits.rows[0].expires_at, reason: limits.rows[0].reason, createdBy: limits.rows[0].created_by,
      } : null,
    });
  }
  const user = state.sqlite.prepare("SELECT id,email FROM users WHERE id=? LIMIT 1").get(userId) as any;
  if (!user) return c.json({ ok: false, error: "user_not_found" }, 404);
  const rules = state.sqlite.prepare(
    `SELECT subject_type,subject_id,access_level,enabled,expires_at,reason,created_by,updated_at
     FROM core_user_capability_overrides WHERE user_id=? ORDER BY subject_type,subject_id`,
  ).all(userId) as any[];
  const limits = state.sqlite.prepare(
    "SELECT limits_json,expires_at,reason,created_by,updated_at FROM core_user_limit_overrides WHERE user_id=? LIMIT 1",
  ).get(userId) as any;
  return c.json({
    ok: true, user,
    capabilities: rules.map(row => ({
      subjectType: row.subject_type, subjectId: row.subject_id, accessLevel: row.access_level,
      enabled: Boolean(row.enabled), expiresAt: row.expires_at, reason: row.reason, createdBy: row.created_by,
    })),
    limits: limits?.limits_json ? JSON.parse(limits.limits_json) : null,
    limitOverride: limits ? { expiresAt: limits.expires_at, reason: limits.reason, createdBy: limits.created_by } : null,
  });
});

coreAdmin.put("/user-policies/:userId", async (c) => {
  const userId = c.req.param("userId");
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    capabilities: z.array(corePolicyCapabilitySchema.extend({
      expiresAt: z.string().datetime().nullable().optional(),
      reason: z.string().trim().min(1).max(500),
    })).max(1000),
    limits: corePolicyLimitsSchema.nullable(),
    limitsExpiresAt: z.string().datetime().nullable().optional(),
    limitsReason: z.string().trim().min(1).max(500).optional(),
    reason: z.string().trim().min(1).max(500),
  }).strict().safeParse(body.data);
  if (!parsed.success || !userId || userId.length > 128) return c.json({ ok: false, error: "invalid_input" }, 400);
  const catalog = await loadCoreCatalog();
  const catalogError = validateCoreCatalogRules(parsed.data.capabilities, catalog);
  if (catalogError) return c.json({ ok: false, error: catalogError }, 400);
  const now = new Date();
  const actor = c.get("user").id;
  const seen = new Set<string>();
  for (const rule of parsed.data.capabilities) {
    const key = rule.subjectType + ":" + rule.subjectId;
    if (seen.has(key)) return c.json({ ok: false, error: "duplicate_capability_override" }, 400);
    seen.add(key);
    if (rule.expiresAt && Date.parse(rule.expiresAt) <= now.getTime()) return c.json({ ok: false, error: "override_expiry_must_be_future" }, 400);
  }
  if (parsed.data.limitsExpiresAt && Date.parse(parsed.data.limitsExpiresAt) <= now.getTime()) {
    return c.json({ ok: false, error: "override_expiry_must_be_future" }, 400);
  }
  if (parsed.data.limits && !parsed.data.limitsReason) return c.json({ ok: false, error: "limits_reason_required" }, 400);

  const auditMeta = {
    reason: parsed.data.reason,
    capabilityOverrideCount: parsed.data.capabilities.length,
    limitsOverride: parsed.data.limits !== null,
  };
  const limitsJson = parsed.data.limits ? JSON.stringify(parsed.data.limits) : null;

  if (isPg()) {
    const exists = await pg().query("SELECT id FROM users WHERE id=$1 LIMIT 1", [userId]);
    if (!exists.rowCount) return c.json({ ok: false, error: "user_not_found" }, 404);
    await tx(async (cx) => {
      await cx.query("DELETE FROM core_user_capability_overrides WHERE user_id=$1", [userId]);
      for (const rule of parsed.data.capabilities) {
        await cx.query(
          `INSERT INTO core_user_capability_overrides(
             user_id,subject_type,subject_id,access_level,enabled,expires_at,reason,created_by,updated_at
           ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [userId, rule.subjectType, rule.subjectId, rule.accessLevel, rule.enabled,
           rule.expiresAt ? new Date(rule.expiresAt) : null, rule.reason, actor, now],
        );
      }
      if (parsed.data.limits && limitsJson) {
        await cx.query(
          `INSERT INTO core_user_limit_overrides(user_id,limits_json,expires_at,reason,created_by,updated_at)
           VALUES($1,$2::jsonb,$3,$4,$5,$6)
           ON CONFLICT(user_id) DO UPDATE SET limits_json=EXCLUDED.limits_json,expires_at=EXCLUDED.expires_at,
             reason=EXCLUDED.reason,created_by=EXCLUDED.created_by,updated_at=EXCLUDED.updated_at`,
          [userId, limitsJson, parsed.data.limitsExpiresAt ? new Date(parsed.data.limitsExpiresAt) : null,
           parsed.data.limitsReason, actor, now],
        );
      } else {
        await cx.query("DELETE FROM core_user_limit_overrides WHERE user_id=$1", [userId]);
      }
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.user_policy.updated','user',$3,$4::jsonb,$5)`,
        [randomUUID(), actor, userId, JSON.stringify(auditMeta), now],
      );
    });
    return c.json({ ok: true, userId, capabilityOverrideCount: parsed.data.capabilities.length });
  }

  const exists = state.sqlite.prepare("SELECT id FROM users WHERE id=? LIMIT 1").get(userId);
  if (!exists) return c.json({ ok: false, error: "user_not_found" }, 404);
  state.sqlite.transaction(() => {
    state.sqlite.prepare("DELETE FROM core_user_capability_overrides WHERE user_id=?").run(userId);
    const insertRule = state.sqlite.prepare(
      `INSERT INTO core_user_capability_overrides(
         user_id,subject_type,subject_id,access_level,enabled,expires_at,reason,created_by,updated_at
       ) VALUES(?,?,?,?,?,?,?,?,?)`,
    );
    for (const rule of parsed.data.capabilities) {
      insertRule.run(userId, rule.subjectType, rule.subjectId, rule.accessLevel, rule.enabled ? 1 : 0,
        rule.expiresAt ? Date.parse(rule.expiresAt) : null, rule.reason, actor, now.getTime());
    }
    if (parsed.data.limits && limitsJson) {
      state.sqlite.prepare(
        `INSERT INTO core_user_limit_overrides(user_id,limits_json,expires_at,reason,created_by,updated_at)
         VALUES(?,?,?,?,?,?)
         ON CONFLICT(user_id) DO UPDATE SET limits_json=excluded.limits_json,expires_at=excluded.expires_at,
           reason=excluded.reason,created_by=excluded.created_by,updated_at=excluded.updated_at`,
      ).run(userId, limitsJson, parsed.data.limitsExpiresAt ? Date.parse(parsed.data.limitsExpiresAt) : null,
        parsed.data.limitsReason, actor, now.getTime());
    } else {
      state.sqlite.prepare("DELETE FROM core_user_limit_overrides WHERE user_id=?").run(userId);
    }
    state.sqlite.prepare(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(randomUUID(), actor, "core.user_policy.updated", "user", userId, JSON.stringify(auditMeta), now.getTime());
  }).immediate();
  return c.json({ ok: true, userId, capabilityOverrideCount: parsed.data.capabilities.length });
});
