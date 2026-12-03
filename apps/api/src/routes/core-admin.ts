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
