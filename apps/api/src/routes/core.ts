import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID } from "node:crypto";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";

export const core = new Hono<Authed>();
core.use("*", requireAuth);

async function currentEntitlement(userId: string) {
  if (isPg()) {
    const r = await pg().query(
      `SELECT s.id AS subscription_id, s.current_period_end, p.id AS plan_id,
              e.max_devices, e.offline_grace_hours
       FROM subscriptions s
       JOIN plans p ON p.id=s.plan_id
       JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=true
       WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end > now()
       ORDER BY s.current_period_end DESC LIMIT 1`,
      [userId],
    );
    return r.rows[0] ?? null;
  }
  return state.sqlite.prepare(
    `SELECT s.id AS subscription_id, s.current_period_end, p.id AS plan_id,
            e.max_devices, e.offline_grace_hours
     FROM subscriptions s
     JOIN plans p ON p.id=s.plan_id
     JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=1
     WHERE s.user_id=? AND s.status='active' AND s.current_period_end > ?
     ORDER BY s.current_period_end DESC LIMIT 1`,
  ).get(userId, Date.now()) ?? null;
}

core.get("/license", async (c) => {
  const userId = c.get("user").id;
  const entitlement = await currentEntitlement(userId);
  if (!entitlement) return c.json({ ok: true, product: "axyron-core", status: "inactive", reason: "active_core_subscription_required", installations: [] });
  const installations = isPg()
    ? (await pg().query(
        `SELECT id,device_id,device_name,platform,core_version,status,created_at,last_seen_at
         FROM core_installations WHERE user_id=$1 ORDER BY created_at DESC`, [userId],
      )).rows
    : state.sqlite.prepare(
        `SELECT id,device_id,device_name,platform,core_version,status,created_at,last_seen_at
         FROM core_installations WHERE user_id=? ORDER BY created_at DESC`,
      ).all(userId);
  return c.json({
    ok: true, product: "axyron-core", status: "active",
    subscriptionId: entitlement.subscription_id, planId: entitlement.plan_id,
    expiresAt: entitlement.current_period_end,
    maxDevices: Number(entitlement.max_devices),
    offlineGraceHours: Number(entitlement.offline_grace_hours),
    installations,
  });
});

core.post("/installations", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: body.error === "payload_too_large" ? "payload_too_large" : "invalid_input" }, 400);
  const parsed = z.object({
    deviceId: z.string().uuid(),
    deviceName: z.string().trim().min(1).max(120),
    platform: z.enum(["windows","linux","macos"]),
    coreVersion: z.string().regex(/^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(?:[-+][0-9A-Za-z.-]+)?$/).max(64),
  }).strict().safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);

  const userId = c.get("user").id;
  const now = new Date();
  const installationId = randomUUID();
  try {
    if (isPg()) {
      const result = await tx(async (cx) => {
        // Serialize registrations per account before enforcing the device cap.
        await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
        const existing = (await cx.query(
          "SELECT id,status FROM core_installations WHERE user_id=$1 AND device_id=$2 LIMIT 1",
          [userId, parsed.data.deviceId],
        )).rows[0];
        const entitlement = (await cx.query(
          `SELECT s.id AS subscription_id,e.max_devices
           FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=true
           WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end > now()
           ORDER BY s.current_period_end DESC LIMIT 1`, [userId],
        )).rows[0];
        if (!entitlement) return { error: "active_core_subscription_required" as const };
        if (existing?.status === "active") {
          const updated = await cx.query(
            `UPDATE core_installations SET device_name=$3,platform=$4,core_version=$5,last_seen_at=$6
             WHERE id=$1 AND user_id=$2 RETURNING id,device_id,device_name,platform,core_version,status,created_at,last_seen_at`,
            [existing.id,userId,parsed.data.deviceName,parsed.data.platform,parsed.data.coreVersion,now],
          );
          return { installation: updated.rows[0], maxDevices: Number(entitlement.max_devices), existing: true };
        }
        const count = await cx.query(
          "SELECT count(*)::int AS count FROM core_installations WHERE user_id=$1 AND status='active'", [userId],
        );
        if (Number(count.rows[0]?.count ?? 0) >= Number(entitlement.max_devices)) return { error: "device_limit_reached" as const };
        if (existing?.status === "revoked") {
          const updated = await cx.query(
            `UPDATE core_installations SET status='active',subscription_id=$3,device_name=$4,platform=$5,
             core_version=$6,last_seen_at=$7,revoked_at=NULL WHERE id=$1 AND user_id=$2
             RETURNING id,device_id,device_name,platform,core_version,status,created_at,last_seen_at`,
            [existing.id,userId,entitlement.subscription_id,parsed.data.deviceName,parsed.data.platform,parsed.data.coreVersion,now],
          );
          return { installation: updated.rows[0], maxDevices: Number(entitlement.max_devices), existing: true };
        }
        const inserted = await cx.query(
          `INSERT INTO core_installations(id,user_id,subscription_id,device_id,device_name,platform,core_version,created_at,last_seen_at)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8)
           RETURNING id,device_id,device_name,platform,core_version,status,created_at,last_seen_at`,
          [installationId,userId,entitlement.subscription_id,parsed.data.deviceId,parsed.data.deviceName,parsed.data.platform,parsed.data.coreVersion,now],
        );
        return { installation: inserted.rows[0], maxDevices: Number(entitlement.max_devices), existing: false };
      });
      if ("error" in result) return c.json({ ok: false, error: result.error }, result.error === "device_limit_reached" ? 409 : 403);
      return c.json({ ok: true, ...result }, result.existing ? 200 : 201);
    }

    const result = state.sqlite.transaction(() => {
      const existing = state.sqlite.prepare("SELECT id,status FROM core_installations WHERE user_id=? AND device_id=? LIMIT 1").get(userId,parsed.data.deviceId) as any;
      const entitlement = state.sqlite.prepare(
        `SELECT s.id AS subscription_id,e.max_devices
         FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=1
         WHERE s.user_id=? AND s.status='active' AND s.current_period_end > ?
         ORDER BY s.current_period_end DESC LIMIT 1`,
      ).get(userId,Date.now()) as any;
      if (!entitlement) return { error: "active_core_subscription_required" as const };
      if (existing?.status === "active") {
        state.sqlite.prepare(
          "UPDATE core_installations SET device_name=?,platform=?,core_version=?,last_seen_at=? WHERE id=? AND user_id=?",
        ).run(parsed.data.deviceName,parsed.data.platform,parsed.data.coreVersion,Date.now(),existing.id,userId);
        return { installation: state.sqlite.prepare("SELECT id,device_id,device_name,platform,core_version,status,created_at,last_seen_at FROM core_installations WHERE id=?").get(existing.id), maxDevices: Number(entitlement.max_devices), existing: true };
      }
      const count = state.sqlite.prepare("SELECT count(*) AS count FROM core_installations WHERE user_id=? AND status='active'").get(userId) as any;
      if (Number(count.count) >= Number(entitlement.max_devices)) return { error: "device_limit_reached" as const };
      if (existing?.status === "revoked") {
        state.sqlite.prepare(
          `UPDATE core_installations SET status='active',subscription_id=?,device_name=?,platform=?,core_version=?,last_seen_at=?,revoked_at=NULL WHERE id=? AND user_id=?`,
        ).run(entitlement.subscription_id,parsed.data.deviceName,parsed.data.platform,parsed.data.coreVersion,Date.now(),existing.id,userId);
        return { installation: state.sqlite.prepare("SELECT id,device_id,device_name,platform,core_version,status,created_at,last_seen_at FROM core_installations WHERE id=?").get(existing.id), maxDevices: Number(entitlement.max_devices), existing: true };
      }
      state.sqlite.prepare(
        `INSERT INTO core_installations(id,user_id,subscription_id,device_id,device_name,platform,core_version,created_at,last_seen_at)
         VALUES(?,?,?,?,?,?,?,?,?)`,
      ).run(installationId,userId,entitlement.subscription_id,parsed.data.deviceId,parsed.data.deviceName,parsed.data.platform,parsed.data.coreVersion,Date.now(),Date.now());
      return { installation: state.sqlite.prepare("SELECT id,device_id,device_name,platform,core_version,status,created_at,last_seen_at FROM core_installations WHERE id=?").get(installationId), maxDevices: Number(entitlement.max_devices), existing: false };
    }).immediate();
    if ("error" in result) return c.json({ ok: false, error: result.error }, result.error === "device_limit_reached" ? 409 : 403);
    return c.json({ ok: true, ...result }, result.existing ? 200 : 201);
  } catch {
    return c.json({ ok: false, error: "installation_registration_failed" }, 503);
  }
});

core.delete("/installations/:id", async (c) => {
  const id = c.req.param("id");
  if (!z.string().uuid().safeParse(id).success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const now = new Date();
  if (isPg()) {
    const result = await pg().query(
      `UPDATE core_installations SET status='revoked',revoked_at=$3
       WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id`, [id,userId,now],
    );
    if (!result.rowCount) return c.json({ ok: false, error: "installation_not_found" }, 404);
  } else {
    const result = state.sqlite.prepare(
      "UPDATE core_installations SET status='revoked',revoked_at=? WHERE id=? AND user_id=? AND status='active'",
    ).run(Date.now(),id,userId);
    if (!result.changes) return c.json({ ok: false, error: "installation_not_found" }, 404);
  }
  return c.json({ ok: true, installationId: id, status: "revoked" });
});
