import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID, createHash, createPrivateKey, sign as cryptoSign } from "node:crypto";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { hashToken, makeToken } from "../lib/auth.ts";

export const core = new Hono<Authed>();
const FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";
// The PKCE code exchange is intentionally public: the native client has no bearer token yet.
 // All other Core endpoints still require an authenticated AXYRON ATOMIC session.
core.use("*", async (c, next) => {
  if (c.req.method === "POST" && c.req.path.endsWith("/oauth/token")) {
    await next();
    return;
  }
  await requireAuth(c, next);
});

core.get("/session", async (c) => {
  const user = c.get("user");
  const sessionId = c.get("sessionId");
  const row = isPg()
    ? (await pg().query(
        "SELECT expires_at FROM sessions WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL LIMIT 1",
        [sessionId, user.id],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT expires_at FROM sessions WHERE id=? AND user_id=? AND revoked_at IS NULL LIMIT 1",
      ).get(sessionId, user.id) as any;
  if (!row) return c.json({ ok: false, error: "session_not_found" }, 401);
  return c.json({
    ok: true,
    user: { id: user.id, email: user.email, role: user.role, status: user.status },
    session: { id: sessionId, expiresAt: row.expires_at },
  });
});

async function currentEntitlement(userId: string) {
  if (isPg()) {
    const r = await pg().query(
      `SELECT s.id AS subscription_id, s.current_period_end, p.id AS plan_id,
              e.max_devices, e.offline_grace_hours
       FROM subscriptions s
       JOIN plans p ON p.id=s.plan_id
       JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=true
       WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end > now()
         AND p.id<>$2
       ORDER BY s.current_period_end DESC LIMIT 1`,
      [userId, FREE_PLAN_ID],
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
       AND p.id<>?
     ORDER BY s.current_period_end DESC LIMIT 1`,
  ).get(userId, Date.now(), FREE_PLAN_ID) ?? null;
}

function validLoopbackRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" || url.username || url.password || url.search || url.hash) return false;
    if (url.hostname !== "127.0.0.1" && url.hostname !== "localhost" && url.hostname !== "[::1]") return false;
    if (url.pathname !== "/callback") return false;
    return !!url.port && Number(url.port) >= 1 && Number(url.port) <= 65535;
  } catch {
    return false;
  }
}

core.post("/oauth/authorize", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    redirectUri: z.string().max(256),
    codeChallenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  }).strict().safeParse(body.data);
  if (!parsed.success || !validLoopbackRedirect(parsed.data.redirectUri)) {
    return c.json({ ok: false, error: "invalid_redirect_or_pkce" }, 400);
  }
  const code = randomUUID().replace(/-/g, "") + randomUUID().replace(/-/g, "");
  const codeHash = createHash("sha256").update(code).digest("hex");
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 5 * 60_000);
  const userId = c.get("user").id;
  try {
    if (isPg()) {
      await pg().query(
        `INSERT INTO core_auth_codes(id,code_hash,user_id,redirect_uri,code_challenge,expires_at,created_at)
         VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), codeHash, userId, parsed.data.redirectUri, parsed.data.codeChallenge, expiresAt, now],
      );
    } else {
      state.sqlite.prepare(
        `INSERT INTO core_auth_codes(id,code_hash,user_id,redirect_uri,code_challenge,expires_at,created_at)
         VALUES(?,?,?,?,?,?,?)`,
      ).run(randomUUID(), codeHash, userId, parsed.data.redirectUri, parsed.data.codeChallenge, expiresAt.getTime(), now.getTime());
    }
  } catch {
    return c.json({ ok: false, error: "authorization_unavailable" }, 503);
  }
  return c.json({ ok: true, code, expiresAt: expiresAt.toISOString() });
});

core.post("/oauth/token", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    code: z.string().min(40).max(128),
    codeVerifier: z.string().min(43).max(128),
    redirectUri: z.string().max(256),
  }).strict().safeParse(body.data);
  if (!parsed.success || !validLoopbackRedirect(parsed.data.redirectUri)) {
    return c.json({ ok: false, error: "invalid_token_request" }, 400);
  }
  const codeHash = createHash("sha256").update(parsed.data.code).digest("hex");
  const challenge = createHash("sha256").update(parsed.data.codeVerifier).digest("base64url");
  const now = new Date();
  try {
    if (isPg()) {
      const result = await tx(async (cx) => {
        const row = (await cx.query(
          `SELECT id,user_id,redirect_uri,code_challenge FROM core_auth_codes
           WHERE code_hash=$1 AND expires_at>$2 AND used_at IS NULL LIMIT 1 FOR UPDATE`,
          [codeHash, now],
        )).rows[0];
        if (!row || row.redirect_uri !== parsed.data.redirectUri || row.code_challenge !== challenge) return null;
        const consumed = await cx.query(
          "UPDATE core_auth_codes SET used_at=$1 WHERE id=$2 AND used_at IS NULL RETURNING id",
          [now, row.id],
        );
        if (consumed.rowCount !== 1) return null;
        const token = makeToken();
        const sessionId = randomUUID();
        await cx.query(
          `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at)
           VALUES($1,$2,$3,$4,$5)`,
          [sessionId, row.user_id, hashToken(token), new Date(now.getTime() + 24 * 60 * 60_000), now],
        );
        return { token, sessionId, userId: row.user_id };
      });
      if (!result) return c.json({ ok: false, error: "invalid_or_expired_code" }, 400);
      return c.json({ ok: true, token: result.token, tokenType: "Bearer", expiresIn: 86400 });
    }
    const result = state.sqlite.transaction(() => {
      const row = state.sqlite.prepare(
        `SELECT id,user_id,redirect_uri,code_challenge FROM core_auth_codes
         WHERE code_hash=? AND expires_at>? AND used_at IS NULL LIMIT 1`,
      ).get(codeHash, now.getTime()) as any;
      if (!row || row.redirect_uri !== parsed.data.redirectUri || row.code_challenge !== challenge) return null;
      const consumed = state.sqlite.prepare(
        "UPDATE core_auth_codes SET used_at=? WHERE id=? AND used_at IS NULL",
      ).run(now.getTime(), row.id);
      if (Number(consumed.changes) !== 1) return null;
      const token = makeToken();
      const sessionId = randomUUID();
      state.sqlite.prepare(
        `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at)
         VALUES(?,?,?,?,?)`,
      ).run(sessionId, row.user_id, hashToken(token), now.getTime() + 24 * 60 * 60_000, now.getTime());
      return { token, sessionId, userId: row.user_id };
    }).immediate();
    if (!result) return c.json({ ok: false, error: "invalid_or_expired_code" }, 400);
    return c.json({ ok: true, token: result.token, tokenType: "Bearer", expiresIn: 86400 });
  } catch {
    return c.json({ ok: false, error: "token_exchange_unavailable" }, 503);
  }
});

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


function base64url(value: string | Buffer): string {
  return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function unixSeconds(value: unknown): number | null {
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.floor(value > 1_000_000_000_000 ? value / 1000 : value);
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return Math.floor(parsed / 1000);
  }
  return null;
}

function signCoreLease(payload: Record<string, unknown>): { token: string; keyId: string } | null {
  const pem = process.env.AXYRON_CORE_LICENSE_PRIVATE_KEY?.replace(/\\n/g, "\n");
  const keyId = process.env.AXYRON_CORE_LICENSE_KEY_ID?.trim();
  if (!pem || !keyId || !/^[A-Za-z0-9._-]{1,64}$/.test(keyId)) return null;
  try {
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== "ed25519") return null;
    const header = base64url(JSON.stringify({ alg: "EdDSA", typ: "AXYRON-CORE-LICENSE+jwt", kid: keyId }));
    const claims = base64url(JSON.stringify(payload));
    const signingInput = header + "." + claims;
    const signature = cryptoSign(null, Buffer.from(signingInput, "ascii"), privateKey);
    return { token: signingInput + "." + base64url(signature), keyId };
  } catch {
    return null;
  }
}

core.post("/installations/:id/lease", async (c) => {
  const installationId = c.req.param("id");
  if (!z.string().uuid().safeParse(installationId).success) {
    return c.json({ ok: false, error: "invalid_input" }, 400);
  }
  const userId = c.get("user").id;
  const entitlement = await currentEntitlement(userId);
  if (!entitlement) return c.json({ ok: false, error: "active_core_subscription_required" }, 403);

  const installation = isPg()
    ? (await pg().query(
        "UPDATE core_installations SET subscription_id=$3,last_seen_at=now() WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id,device_id",
        [installationId,userId,entitlement.subscription_id],
      )).rows[0]
    : state.sqlite.prepare(
        "UPDATE core_installations SET subscription_id=?,last_seen_at=? WHERE id=? AND user_id=? AND status='active' RETURNING id,device_id",
      ).get(entitlement.subscription_id,Date.now(),installationId,userId);
  if (!installation) return c.json({ ok: false, error: "installation_not_found" }, 404);

  const now = Math.floor(Date.now() / 1000);
  const subscriptionEnd = unixSeconds(entitlement.current_period_end);
  if (subscriptionEnd === null || subscriptionEnd <= now) {
    return c.json({ ok: false, error: "active_core_subscription_required" }, 403);
  }
  const expiresAt = Math.min(now + 24 * 60 * 60, subscriptionEnd);
  const offlineGraceHours = Number(entitlement.offline_grace_hours);
  if (!Number.isInteger(offlineGraceHours) || offlineGraceHours < 0 || offlineGraceHours > 720) {
    return c.json({ ok: false, error: "license_entitlement_invalid" }, 503);
  }
  const offlineUntil = expiresAt + offlineGraceHours * 60 * 60;
  const lease = signCoreLease({
    iss: "https://api.axyronatomic.com",
    aud: "axyron-core",
    product: "axyron-core",
    license_id: entitlement.subscription_id,
    account_id: userId,
    installation_id: installation.id,
    device_id: installation.device_id,
    plan_id: entitlement.plan_id,
    iat: now,
    nbf: now - 30,
    exp: expiresAt,
    offline_until: offlineUntil,
  });
  if (!lease) return c.json({ ok: false, error: "license_signing_unavailable" }, 503);
  return c.json({
    ok: true,
    product: "axyron-core",
    token: lease.token,
    keyId: lease.keyId,
    expiresAt,
    offlineUntil,
  });
});

core.post("/installations", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: body.error === "payload_too_large" ? "payload_too_large" : "invalid_input" }, 400);
  const parsed = z.object({
    deviceId: z.string().uuid(),
    deviceName: z.string().trim().min(1).max(120),
    platform: z.enum(["windows","linux","macos"]),
    coreVersion: z.string().regex(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+][0-9A-Za-z.-]+)?$/).max(64),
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
    const revoked = await tx(async (cx) => {
      const result = await cx.query(
        `UPDATE core_installations SET status='revoked',revoked_at=$3
         WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id`, [id,userId,now],
      );
      if (!result.rowCount) return false;
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.installation.revoked','core_installation',$3,$4::jsonb,$5)`,
        [randomUUID(),userId,id,JSON.stringify({}),now],
      );
      return true;
    });
    if (!revoked) return c.json({ ok: false, error: "installation_not_found" }, 404);
  } else {
    const revoked = state.sqlite.transaction(() => {
      const result = state.sqlite.prepare(
        "UPDATE core_installations SET status='revoked',revoked_at=? WHERE id=? AND user_id=? AND status='active'",
      ).run(now.getTime(),id,userId);
      if (!result.changes) return false;
      state.sqlite.prepare(
        "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
      ).run(randomUUID(),userId,"core.installation.revoked","core_installation",id,JSON.stringify({}),now.getTime());
      return true;
    }).immediate();
    if (!revoked) return c.json({ ok: false, error: "installation_not_found" }, 404);
  }
  return c.json({ ok: true, installationId: id, status: "revoked" });
});


function decodePolicyObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* malformed persisted policy fails closed to an empty object */ }
  }
  return {};
}

core.get("/policy", async (c) => {
  const installationId = c.req.query("installationId")?.trim() || "";
  if (!z.string().uuid().safeParse(installationId).success) {
    return c.json({ ok: false, error: "valid_installation_id_required" }, 400);
  }
  const userId = c.get("user").id;
  const entitlement = await currentEntitlement(userId);
  if (!entitlement) {
    return c.json({
      ok: true, status: "inactive", reason: "active_core_subscription_required",
      capabilities: [], limits: {},
    });
  }

  const installation = isPg()
    ? (await pg().query(
        "SELECT id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1",
        [installationId, userId],
      )).rows[0]
    : state.sqlite.prepare(
        "SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1",
      ).get(installationId, userId);
  if (!installation) return c.json({ ok: false, error: "active_installation_not_found" }, 404);

  const now = new Date();
  let planRules: any[] = [];
  let planLimits: unknown = {};
  let userRules: any[] = [];
  let userLimits: any = null;
  if (isPg()) {
    const [rules, limits, overrides, limitOverride] = await Promise.all([
      pg().query(
        `SELECT subject_type,subject_id,access_level,enabled
         FROM core_plan_capability_rules WHERE plan_id=$1 ORDER BY subject_type,subject_id`,
        [entitlement.plan_id],
      ),
      pg().query("SELECT limits_json FROM core_plan_limits WHERE plan_id=$1 LIMIT 1", [entitlement.plan_id]),
      pg().query(
        `SELECT subject_type,subject_id,access_level,enabled
         FROM core_user_capability_overrides
         WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>$2)
         ORDER BY subject_type,subject_id`,
        [userId, now],
      ),
      pg().query(
        "SELECT limits_json FROM core_user_limit_overrides WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>$2) LIMIT 1",
        [userId, now],
      ),
    ]);
    planRules = rules.rows;
    planLimits = limits.rows[0]?.limits_json ?? {};
    userRules = overrides.rows;
    userLimits = limitOverride.rows[0] ?? null;
  } else {
    planRules = state.sqlite.prepare(
      `SELECT subject_type,subject_id,access_level,enabled
       FROM core_plan_capability_rules WHERE plan_id=? ORDER BY subject_type,subject_id`,
    ).all(entitlement.plan_id) as any[];
    const limits = state.sqlite.prepare("SELECT limits_json FROM core_plan_limits WHERE plan_id=? LIMIT 1").get(entitlement.plan_id) as any;
    planLimits = limits?.limits_json ?? {};
    userRules = state.sqlite.prepare(
      `SELECT subject_type,subject_id,access_level,enabled
       FROM core_user_capability_overrides
       WHERE user_id=? AND (expires_at IS NULL OR expires_at>?)
       ORDER BY subject_type,subject_id`,
    ).all(userId, now.getTime()) as any[];
    userLimits = state.sqlite.prepare(
      "SELECT limits_json FROM core_user_limit_overrides WHERE user_id=? AND (expires_at IS NULL OR expires_at>?) LIMIT 1",
    ).get(userId, now.getTime()) as any;
  }

  const effective = new Map<string, { subjectType: string; subjectId: string; accessLevel: string; enabled: boolean; source: string }>();
  for (const row of planRules) {
    const subjectType = String(row.subject_type);
    const subjectId = String(row.subject_id);
    if (!["agent", "tool", "skill"].includes(subjectType)) continue;
    if (!["none", "read", "execute", "controlled"].includes(String(row.access_level))) continue;
    effective.set(subjectType + ":" + subjectId, {
      subjectType, subjectId, accessLevel: String(row.access_level),
      enabled: row.enabled === true || row.enabled === 1, source: "plan",
    });
  }
  for (const row of userRules) {
    const subjectType = String(row.subject_type);
    const subjectId = String(row.subject_id);
    if (!["agent", "tool", "skill"].includes(subjectType)) continue;
    if (!["none", "read", "execute", "controlled"].includes(String(row.access_level))) continue;
    effective.set(subjectType + ":" + subjectId, {
      subjectType, subjectId,
      accessLevel: row.enabled === false || row.enabled === 0 ? "none" : String(row.access_level),
      enabled: row.enabled === true || row.enabled === 1,
      source: "administrator_override",
    });
  }

  const planLimitsObject = decodePolicyObject(planLimits);
  const overrideLimitsObject = userLimits ? decodePolicyObject(userLimits.limits_json) : null;
  const effectiveLimits = overrideLimitsObject ?? planLimitsObject;
  return c.json({
    ok: true, status: "active", planId: entitlement.plan_id,
    subscriptionId: entitlement.subscription_id,
    expiresAt: entitlement.current_period_end,
    installationId,
    capabilities: Array.from(effective.values()).sort((a, b) =>
      a.subjectType.localeCompare(b.subjectType) || a.subjectId.localeCompare(b.subjectId)),
    limits: effectiveLimits,
    policyVersion: "plan-policy-v1",
  });
});
