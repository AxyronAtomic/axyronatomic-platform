import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID, randomBytes, createHash, createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, sign as cryptoSign } from "node:crypto";
import { state } from "../lib/state.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { readJsonBodySafe } from "../lib/safe-json.ts";
import { hashToken, makeToken } from "../lib/auth.ts";

export const core = new Hono<Authed>();

const REFRESH_REPLAY_WINDOW_MS = 5 * 60_000;
function encryptRefreshReplayToken(token: string): string | null {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) return null;
  try {
    const key = createHash("sha256").update("axyron-core-refresh-replay:v1:").update(secret).digest();
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
    return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
  } catch { return null; }
}
function decryptRefreshReplayToken(value: unknown): string | null {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32 || typeof value !== "string") return null;
  try {
    const [version, ivText, tagText, dataText, extra] = value.split(".");
    if (version !== "v1" || !ivText || !tagText || !dataText || extra !== undefined) return null;
    const iv = Buffer.from(ivText, "base64url");
    const tag = Buffer.from(tagText, "base64url");
    const data = Buffer.from(dataText, "base64url");
    if (iv.length !== 12 || tag.length !== 16 || data.length < 32 || data.length > 512) return null;
    const key = createHash("sha256").update("axyron-core-refresh-replay:v1:").update(secret).digest();
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const token = Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
    return /^[A-Za-z0-9_-]{32,256}$/.test(token) ? token : null;
  } catch { return null; }
}
const FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";
// The PKCE code exchange is intentionally public: the native client has no bearer token yet.
 // All other Core endpoints still require an authenticated AXYRON ATOMIC session.
core.use("*", async (c, next) => {
  if ((c.req.method === "POST" && (c.req.path.endsWith("/oauth/token") || c.req.path.endsWith("/oauth/refresh"))) ||
      (c.req.method === "GET" && c.req.path.endsWith("/release/public-key"))) {
    await next();
    return;
  }
  return await requireAuth(c, next);
});

/**
 * Public bootstrap endpoint: returns only the Ed25519 release-verification
 * public key derived from the Platform-held private key. Never returns a
 * private key or the separate customer-license signing key.
 */
core.get("/release/public-key", (c) => {
  const pem = process.env.AXYRON_RELEASE_MANIFEST_PRIVATE_KEY?.replace(/\\n/g, "\n");
  if (!pem) return c.json({ ok: false, error: "release_signing_key_unavailable" }, 503);
  try {
    const privateKey = createPrivateKey(pem);
    if (privateKey.asymmetricKeyType !== "ed25519") {
      return c.json({ ok: false, error: "release_signing_key_invalid" }, 503);
    }
    const publicKeyPem = createPublicKey(privateKey).export({
      type: "spki",
      format: "pem",
    }).toString();
    return c.json({ ok: true, algorithm: "Ed25519", publicKeyPem });
  } catch {
    return c.json({ ok: false, error: "release_signing_key_invalid" }, 503);
  }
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
         AND NOT EXISTS (
           SELECT 1 FROM subscription_period_revocations r
           WHERE r.subscription_id=s.id AND now()>=r.period_start AND now()<r.period_end
         )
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
       AND NOT EXISTS (
         SELECT 1 FROM subscription_period_revocations r
         WHERE r.subscription_id=s.id AND ? >= r.period_start AND ? < r.period_end
       )
     ORDER BY s.current_period_end DESC LIMIT 1`,
  ).get(userId, Date.now(), FREE_PLAN_ID, Date.now(), Date.now()) ?? null;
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
    const accessToken = makeToken();
    const refreshToken = makeToken();
    const sessionId = randomUUID();
    const refreshId = randomUUID();
    const familyId = randomUUID();
    const accessExpiresAt = new Date(now.getTime() + 15 * 60_000);
    const refreshExpiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60_000);
    let userId: string | null = null;
    if (isPg()) {
      userId = await tx(async (cx) => {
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
        await cx.query(
          `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_type)
           VALUES($1,$2,$3,$4,$5,'core_service')`,
          [sessionId, row.user_id, hashToken(accessToken), accessExpiresAt, now],
        );
        await cx.query(
          `INSERT INTO core_service_refresh_tokens
           (id,family_id,user_id,session_id,token_hash,expires_at,created_at)
           VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [refreshId, familyId, row.user_id, sessionId, hashToken(refreshToken), refreshExpiresAt, now],
        );
        return String(row.user_id);
      });
    } else {
      userId = state.sqlite.transaction(() => {
        const row = state.sqlite.prepare(
          `SELECT id,user_id,redirect_uri,code_challenge FROM core_auth_codes
           WHERE code_hash=? AND expires_at>? AND used_at IS NULL LIMIT 1`,
        ).get(codeHash, now.getTime()) as any;
        if (!row || row.redirect_uri !== parsed.data.redirectUri || row.code_challenge !== challenge) return null;
        const consumed = state.sqlite.prepare(
          "UPDATE core_auth_codes SET used_at=? WHERE id=? AND used_at IS NULL",
        ).run(now.getTime(), row.id);
        if (Number(consumed.changes) !== 1) return null;
        state.sqlite.prepare(
          `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_type)
           VALUES(?,?,?,?,?,'core_service')`,
        ).run(sessionId, row.user_id, hashToken(accessToken), accessExpiresAt.getTime(), now.getTime());
        state.sqlite.prepare(
          `INSERT INTO core_service_refresh_tokens
           (id,family_id,user_id,session_id,token_hash,expires_at,created_at)
           VALUES(?,?,?,?,?,?,?)`,
        ).run(refreshId, familyId, row.user_id, sessionId, hashToken(refreshToken), refreshExpiresAt.getTime(), now.getTime());
        return String(row.user_id);
      }).immediate();
    }
    if (!userId) return c.json({ ok: false, error: "invalid_or_expired_code" }, 400);
    return c.json({
      ok: true, token: accessToken, tokenType: "Bearer", expiresIn: 900,
      refreshToken, refreshExpiresIn: 2_592_000, tokenScope: "core_service",
    });
  } catch {
    return c.json({ ok: false, error: "token_exchange_unavailable" }, 503);
  }
});

core.post("/oauth/refresh", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    refreshToken: z.string().min(32).max(256),
    installationId: z.string().uuid(),
    requestId: z.string().uuid().optional(),
  }).strict().safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_refresh_request" }, 400);

  const nextRefreshToken = makeToken();
  const replayCiphertext = encryptRefreshReplayToken(nextRefreshToken);
  if (!replayCiphertext) return c.json({ ok: false, error: "refresh_recovery_unavailable" }, 503);
  const now = new Date();
  const tokenHash = hashToken(parsed.data.refreshToken);
  const accessToken = makeToken();
  const nextSessionId = randomUUID();
  const nextRefreshId = randomUUID();
  const accessExpiresAt = new Date(now.getTime() + 15 * 60_000);
  const refreshExpiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60_000);
  const requestId = parsed.data.requestId ?? randomUUID();
  const installationId = parsed.data.installationId;
  try {
    const outcome = isPg()
      ? await tx(async (cx) => {
          const current = (await cx.query(
            `SELECT id,family_id,user_id,session_id,installation_id,expires_at,used_at,revoked_at,
                    replaced_by,rotation_request_id,rotation_response_ciphertext
             FROM core_service_refresh_tokens WHERE token_hash=$1 LIMIT 1 FOR UPDATE`,
            [tokenHash],
          )).rows[0];
          if (!current) return { status: "invalid" as const };
          const account = (await cx.query("SELECT status FROM users WHERE id=$1 LIMIT 1", [current.user_id])).rows[0];
          if (!account || account.status !== "active") {
            await cx.query("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id=$1", [current.family_id, now]);
            await cx.query("UPDATE sessions SET revoked_at=COALESCE(revoked_at,$2) WHERE id IN (SELECT session_id FROM core_service_refresh_tokens WHERE family_id=$1)", [current.family_id, now]);
            return { status: "invalid" as const };
          }
          if (current.used_at || current.revoked_at) {
            const replayAge = current.used_at ? now.getTime() - new Date(current.used_at).getTime() : Number.POSITIVE_INFINITY;
            if (current.used_at && current.rotation_request_id === requestId &&
                current.installation_id === installationId && current.revoked_at && new Date(current.revoked_at).getTime() === new Date(current.used_at).getTime() && replayAge >= 0 && replayAge <= REFRESH_REPLAY_WINDOW_MS &&
                current.replaced_by && current.rotation_response_ciphertext) {
              const installation = (await cx.query(
                "SELECT id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1",
                [installationId, current.user_id],
              )).rows[0];
              const entitlement = (await cx.query(
                `SELECT s.id FROM subscriptions s JOIN plans p ON p.id=s.plan_id
                 JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=true
                 WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end>$2
                   AND p.id<>$3 AND NOT EXISTS (
                     SELECT 1 FROM subscription_period_revocations r
                     WHERE r.subscription_id=s.id AND $2>=r.period_start AND $2<r.period_end
                   ) ORDER BY s.current_period_end DESC LIMIT 1`,
                [current.user_id, now, FREE_PLAN_ID],
              )).rows[0];
              const child = (await cx.query(
                `SELECT id,session_id,expires_at,used_at,revoked_at FROM core_service_refresh_tokens
                 WHERE id=$1 AND family_id=$2 LIMIT 1 FOR UPDATE`,
                [current.replaced_by, current.family_id],
              )).rows[0];
              const recoveredToken = decryptRefreshReplayToken(current.rotation_response_ciphertext);
              if (installation && entitlement && child && !child.used_at && !child.revoked_at &&
                  new Date(child.expires_at).getTime() > now.getTime() && recoveredToken) {
                await cx.query("UPDATE sessions SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL", [child.session_id, now]);
                await cx.query(
                  `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_type,core_installation_id)
                   VALUES($1,$2,$3,$4,$5,'core_service',$6)`,
                  [nextSessionId, current.user_id, hashToken(accessToken), accessExpiresAt, now, installationId],
                );
                await cx.query("UPDATE core_service_refresh_tokens SET session_id=$2 WHERE id=$1", [child.id, nextSessionId]);
                return { status: "replayed" as const, refreshToken: recoveredToken };
              }
            }
            await cx.query("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id=$1", [current.family_id, now]);
            await cx.query("UPDATE sessions SET revoked_at=COALESCE(revoked_at,$2) WHERE id IN (SELECT session_id FROM core_service_refresh_tokens WHERE family_id=$1)", [current.family_id, now]);
            return { status: "reuse" as const };
          }
          if (new Date(current.expires_at).getTime() <= now.getTime()) return { status: "invalid" as const };
          if (current.installation_id && current.installation_id !== installationId) return { status: "invalid" as const };
          const installation = (await cx.query(
            "SELECT id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1",
            [installationId, current.user_id],
          )).rows[0];
          if (!installation) return { status: "invalid" as const };
          const entitlement = (await cx.query(
            `SELECT s.id FROM subscriptions s JOIN plans p ON p.id=s.plan_id
             JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=true
             WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end>$2
               AND p.id<>$3 AND NOT EXISTS (
                 SELECT 1 FROM subscription_period_revocations r
                 WHERE r.subscription_id=s.id AND $2>=r.period_start AND $2<r.period_end
               ) ORDER BY s.current_period_end DESC LIMIT 1`,
            [current.user_id, now, FREE_PLAN_ID],
          )).rows[0];
          if (!entitlement) {
            await cx.query("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id=$1", [current.family_id, now]);
            await cx.query("UPDATE sessions SET revoked_at=COALESCE(revoked_at,$2) WHERE id IN (SELECT session_id FROM core_service_refresh_tokens WHERE family_id=$1)", [current.family_id, now]);
            return { status: "inactive" as const };
          }
          await cx.query("UPDATE sessions SET revoked_at=$2 WHERE id=$1 AND revoked_at IS NULL", [current.session_id, now]);
          await cx.query(
            `UPDATE core_service_refresh_tokens
             SET used_at=$2,revoked_at=$2,installation_id=$3,rotation_request_id=$4,rotation_response_ciphertext=$5
             WHERE id=$1 AND used_at IS NULL`,
            [current.id, now, installationId, requestId, replayCiphertext],
          );
          await cx.query(
            `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_type,core_installation_id)
             VALUES($1,$2,$3,$4,$5,'core_service',$6)`,
            [nextSessionId, current.user_id, hashToken(accessToken), accessExpiresAt, now, installationId],
          );
          await cx.query(
            `INSERT INTO core_service_refresh_tokens
             (id,family_id,user_id,session_id,installation_id,token_hash,expires_at,created_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
            [nextRefreshId, current.family_id, current.user_id, nextSessionId, installationId, hashToken(nextRefreshToken), refreshExpiresAt, now],
          );
          await cx.query("UPDATE core_service_refresh_tokens SET replaced_by=$2 WHERE id=$1", [current.id, nextRefreshId]);
          return { status: "ok" as const, refreshToken: nextRefreshToken };
        })
      : state.sqlite.transaction(() => {
          const current = state.sqlite.prepare(
            `SELECT id,family_id,user_id,session_id,installation_id,expires_at,used_at,revoked_at,
                    replaced_by,rotation_request_id,rotation_response_ciphertext
             FROM core_service_refresh_tokens WHERE token_hash=? LIMIT 1`,
          ).get(tokenHash) as any;
          if (!current) return { status: "invalid" as const };
          const account = state.sqlite.prepare("SELECT status FROM users WHERE id=? LIMIT 1").get(current.user_id) as any;
          if (!account || account.status !== "active") {
            state.sqlite.prepare("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE family_id=?").run(now.getTime(), current.family_id);
            state.sqlite.prepare("UPDATE sessions SET revoked_at=COALESCE(revoked_at,?) WHERE id IN (SELECT session_id FROM core_service_refresh_tokens WHERE family_id=?)").run(now.getTime(), current.family_id);
            return { status: "invalid" as const };
          }
          if (current.used_at || current.revoked_at) {
            const replayAge = current.used_at ? now.getTime() - Number(current.used_at) : Number.POSITIVE_INFINITY;
            if (current.used_at && current.rotation_request_id === requestId &&
                current.installation_id === installationId && current.revoked_at !== null && Number(current.revoked_at) === Number(current.used_at) && replayAge >= 0 && replayAge <= REFRESH_REPLAY_WINDOW_MS &&
                current.replaced_by && current.rotation_response_ciphertext) {
              const installation = state.sqlite.prepare(
                "SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1",
              ).get(installationId, current.user_id);
              const entitlement = state.sqlite.prepare(
                `SELECT s.id FROM subscriptions s JOIN plans p ON p.id=s.plan_id
                 JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=1
                 WHERE s.user_id=? AND s.status='active' AND s.current_period_end>?
                   AND p.id<>? AND NOT EXISTS (
                     SELECT 1 FROM subscription_period_revocations r
                     WHERE r.subscription_id=s.id AND ? >= r.period_start AND ? < r.period_end
                   ) ORDER BY s.current_period_end DESC LIMIT 1`,
              ).get(current.user_id, now.getTime(), FREE_PLAN_ID, now.getTime(), now.getTime());
              const child = state.sqlite.prepare(
                `SELECT id,session_id,expires_at,used_at,revoked_at FROM core_service_refresh_tokens
                 WHERE id=? AND family_id=? LIMIT 1`,
              ).get(current.replaced_by, current.family_id) as any;
              const recoveredToken = decryptRefreshReplayToken(current.rotation_response_ciphertext);
              if (installation && entitlement && child && !child.used_at && !child.revoked_at &&
                  Number(child.expires_at) > now.getTime() && recoveredToken) {
                state.sqlite.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(now.getTime(), child.session_id);
                state.sqlite.prepare(
                  `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_type,core_installation_id)
                   VALUES(?,?,?,?,?,'core_service',?)`,
                ).run(nextSessionId, current.user_id, hashToken(accessToken), accessExpiresAt.getTime(), now.getTime(), installationId);
                state.sqlite.prepare("UPDATE core_service_refresh_tokens SET session_id=? WHERE id=?").run(nextSessionId, child.id);
                return { status: "replayed" as const, refreshToken: recoveredToken };
              }
            }
            state.sqlite.prepare("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE family_id=?").run(now.getTime(), current.family_id);
            state.sqlite.prepare("UPDATE sessions SET revoked_at=COALESCE(revoked_at,?) WHERE id IN (SELECT session_id FROM core_service_refresh_tokens WHERE family_id=?)").run(now.getTime(), current.family_id);
            return { status: "reuse" as const };
          }
          if (Number(current.expires_at) <= now.getTime()) return { status: "invalid" as const };
          if (current.installation_id && current.installation_id !== installationId) return { status: "invalid" as const };
          const installation = state.sqlite.prepare(
            "SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1",
          ).get(installationId, current.user_id);
          if (!installation) return { status: "invalid" as const };
          const entitlement = state.sqlite.prepare(
            `SELECT s.id FROM subscriptions s JOIN plans p ON p.id=s.plan_id
             JOIN core_plan_entitlements e ON e.plan_id=p.id AND e.enabled=1
             WHERE s.user_id=? AND s.status='active' AND s.current_period_end>?
               AND p.id<>? AND NOT EXISTS (
                 SELECT 1 FROM subscription_period_revocations r
                 WHERE r.subscription_id=s.id AND ? >= r.period_start AND ? < r.period_end
               ) ORDER BY s.current_period_end DESC LIMIT 1`,
          ).get(current.user_id, now.getTime(), FREE_PLAN_ID, now.getTime(), now.getTime());
          if (!entitlement) {
            state.sqlite.prepare("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE family_id=?").run(now.getTime(), current.family_id);
            state.sqlite.prepare("UPDATE sessions SET revoked_at=COALESCE(revoked_at,?) WHERE id IN (SELECT session_id FROM core_service_refresh_tokens WHERE family_id=?)").run(now.getTime(), current.family_id);
            return { status: "inactive" as const };
          }
          state.sqlite.prepare("UPDATE sessions SET revoked_at=? WHERE id=? AND revoked_at IS NULL").run(now.getTime(), current.session_id);
          state.sqlite.prepare(
            `UPDATE core_service_refresh_tokens
             SET used_at=?,revoked_at=?,installation_id=?,rotation_request_id=?,rotation_response_ciphertext=?
             WHERE id=? AND used_at IS NULL`,
          ).run(now.getTime(), now.getTime(), installationId, requestId, replayCiphertext, current.id);
          state.sqlite.prepare(
            `INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at,session_type,core_installation_id)
             VALUES(?,?,?,?,?,'core_service',?)`,
          ).run(nextSessionId, current.user_id, hashToken(accessToken), accessExpiresAt.getTime(), now.getTime(), installationId);
          state.sqlite.prepare(
            `INSERT INTO core_service_refresh_tokens
             (id,family_id,user_id,session_id,installation_id,token_hash,expires_at,created_at)
             VALUES(?,?,?,?,?,?,?,?)`,
          ).run(nextRefreshId, current.family_id, current.user_id, nextSessionId, installationId, hashToken(nextRefreshToken), refreshExpiresAt.getTime(), now.getTime());
          state.sqlite.prepare("UPDATE core_service_refresh_tokens SET replaced_by=? WHERE id=?").run(nextRefreshId, current.id);
          return { status: "ok" as const, refreshToken: nextRefreshToken };
        }).immediate();

    if (outcome.status === "reuse") return c.json({ ok: false, error: "refresh_token_reuse_detected", reauthenticationRequired: true }, 401);
    if (outcome.status === "inactive") return c.json({ ok: false, error: "core_entitlement_inactive" }, 403);
    if (outcome.status !== "ok" && outcome.status !== "replayed") return c.json({ ok: false, error: "invalid_refresh_token" }, 401);
    return c.json({
      ok: true, token: accessToken, tokenType: "Bearer", expiresIn: 900,
      refreshToken: outcome.refreshToken, refreshExpiresIn: 2_592_000, tokenScope: "core_service",
      ...(outcome.status === "replayed" ? { replayRecovered: true } : {}),
    });
  } catch {
    return c.json({ ok: false, error: "refresh_unavailable" }, 503);
  }
});

core.post("/oauth/revoke", async (c) => {
  const userId = c.get("user").id;
  const sessionId = c.get("sessionId");
  const now = new Date();
  try {
    const revoked = isPg()
      ? await tx(async (cx) => {
          // Lock the refresh-family row before touching sessions, matching the
          // refresh rotation lock order and avoiding a revoke/refresh deadlock.
          const family = (await cx.query(
            `SELECT family_id FROM core_service_refresh_tokens
             WHERE session_id=$1 AND user_id=$2
             ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
            [sessionId, userId],
          )).rows[0];
          if (!family) return false;
          await cx.query(
            `UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$1)
             WHERE family_id=$2 AND user_id=$3`,
            [now, family.family_id, userId],
          );
          await cx.query(
            `UPDATE sessions SET revoked_at=COALESCE(revoked_at,$1)
             WHERE user_id=$2 AND id IN (
               SELECT session_id FROM core_service_refresh_tokens WHERE family_id=$3 AND user_id=$2
             )`,
            [now, userId, family.family_id],
          );
          return true;
        })
      : state.sqlite.transaction(() => {
          // SQLite uses an immediate transaction for the same serialized
          // refresh-family revocation boundary.
          const family = state.sqlite.prepare(
            `SELECT family_id FROM core_service_refresh_tokens
             WHERE session_id=? AND user_id=?
             ORDER BY created_at DESC LIMIT 1`,
          ).get(sessionId, userId) as { family_id: string } | undefined;
          if (!family) return false;
          state.sqlite.prepare(
            `UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?)
             WHERE family_id=? AND user_id=?`,
          ).run(now.getTime(), family.family_id, userId);
          state.sqlite.prepare(
            `UPDATE sessions SET revoked_at=COALESCE(revoked_at,?)
             WHERE user_id=? AND id IN (
               SELECT session_id FROM core_service_refresh_tokens WHERE family_id=? AND user_id=?
             )`,
          ).run(now.getTime(), userId, family.family_id, userId);
          return true;
        }).immediate();

    if (!revoked) return c.json({ ok: false, error: "core_service_session_required" }, 403);
    return c.json({ ok: true, revoked: true });
  } catch {
    return c.json({ ok: false, error: "core_session_revocation_unavailable" }, 503);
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

core.get("/installations/:id/lease/status", async (c) => {
  const installationId = c.req.param("id");
  if (!z.string().uuid().safeParse(installationId).success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const entitlement = await currentEntitlement(userId);
  if (isPg()) {
    const installation = (await pg().query(
      "SELECT id,status FROM core_installations WHERE id=$1 AND user_id=$2 LIMIT 1",
      [installationId,userId],
    )).rows[0];
    if (!installation) return c.json({ ok: false, error: "installation_not_found" }, 404);
    const rows = (await pg().query(
      `SELECT id,key_id,issued_at,expires_at,offline_until,revoked_at,revoke_reason
       FROM core_license_leases WHERE installation_id=$1 ORDER BY issued_at DESC LIMIT 10`,
      [installationId],
    )).rows;
    return c.json({ ok: true, installationStatus: installation.status, entitlementActive: Boolean(entitlement), leases: rows.map((x: any) => ({
      id:x.id,keyId:x.key_id,issuedAt:x.issued_at,expiresAt:x.expires_at,offlineUntil:x.offline_until,
      status:x.revoked_at ? "revoked" : new Date(x.expires_at).getTime() <= Date.now() ? "expired" :
        installation.status !== "active" || !entitlement || entitlement.subscription_id !== x.subscription_id ? "inactive" : "active",
      revokedAt:x.revoked_at,revokeReason:x.revoke_reason,
    })) });
  }
  const installation = state.sqlite.prepare(
    "SELECT id,status FROM core_installations WHERE id=? AND user_id=? LIMIT 1",
  ).get(installationId,userId) as any;
  if (!installation) return c.json({ ok: false, error: "installation_not_found" }, 404);
  const rows = state.sqlite.prepare(
    `SELECT id,key_id,issued_at,expires_at,offline_until,revoked_at,revoke_reason
     FROM core_license_leases WHERE installation_id=? ORDER BY issued_at DESC LIMIT 10`,
  ).all(installationId) as any[];
  return c.json({ ok: true, installationStatus: installation.status, entitlementActive: Boolean(entitlement), leases: rows.map(x => ({
    id:x.id,keyId:x.key_id,issuedAt:new Date(x.issued_at * 1000).toISOString(),expiresAt:x.expires_at,offlineUntil:x.offline_until,
    status:x.revoked_at ? "revoked" : x.expires_at <= Math.floor(Date.now()/1000) ? "expired" :
      installation.status !== "active" || !entitlement || entitlement.subscription_id !== x.subscription_id ? "inactive" : "active",
    revokedAt:x.revoked_at ? new Date(x.revoked_at).toISOString() : null,revokeReason:x.revoke_reason,
  })) });
});

core.post("/installations/:id/lease", async (c) => {
  const installationId = c.req.param("id");
  if (!z.string().uuid().safeParse(installationId).success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const entitlement = await currentEntitlement(userId);
  if (!entitlement) return c.json({ ok: false, error: "active_core_subscription_required" }, 403);
  const installation = isPg()
    ? (await pg().query("SELECT id,device_id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1",[installationId,userId])).rows[0]
    : state.sqlite.prepare("SELECT id,device_id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1").get(installationId,userId) as any;
  if (!installation) return c.json({ ok: false, error: "installation_not_found" }, 404);
  const now = Math.floor(Date.now() / 1000);
  const subscriptionEnd = unixSeconds(entitlement.current_period_end);
  if (subscriptionEnd === null || subscriptionEnd <= now) return c.json({ ok: false, error: "active_core_subscription_required" }, 403);
  const expiresAt = Math.min(now + 24 * 60 * 60, subscriptionEnd);
  const offlineGraceHours = Number(entitlement.offline_grace_hours);
  if (!Number.isInteger(offlineGraceHours) || offlineGraceHours < 0 || offlineGraceHours > 720) {
    return c.json({ ok: false, error: "license_entitlement_invalid" }, 503);
  }
  const offlineUntil = expiresAt + offlineGraceHours * 60 * 60;
  const leaseId = randomUUID();
  const lease = signCoreLease({
    iss: "https://api.axyronatomic.com", aud: "axyron-core", product: "axyron-core",
    jti: leaseId, license_id: entitlement.subscription_id, account_id: userId,
    installation_id: installationId, device_id: installation.device_id, plan_id: entitlement.plan_id,
    iat: now, nbf: now - 30, exp: expiresAt, offline_until: offlineUntil,
  });
  if (!lease) return c.json({ ok: false, error: "license_signing_unavailable" }, 503);
  const tokenHash = createHash("sha256").update(lease.token).digest("hex");
  const issuedAt = new Date(now * 1000);
  const expiresDate = new Date(expiresAt * 1000);
  const offlineDate = new Date(offlineUntil * 1000);
  try {
    const saved = isPg()
      ? await tx(async (cx) => {
          const installation = (await cx.query(
            `UPDATE core_installations SET subscription_id=$3,last_seen_at=$4
             WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id,device_id`,
            [installationId,userId,entitlement.subscription_id,issuedAt],
          )).rows[0];
          if (!installation) return false;
          await cx.query(
            `INSERT INTO core_license_leases
             (id,jti,token_hash,user_id,installation_id,subscription_id,plan_id,key_id,issued_at,expires_at,offline_until,created_at)
             VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$9)`,
            [leaseId,leaseId,tokenHash,userId,installationId,entitlement.subscription_id,entitlement.plan_id,lease.keyId,issuedAt,expiresDate,offlineDate],
          );
          return true;
        })
      : state.sqlite.transaction(() => {
          const installation = state.sqlite.prepare(
            `UPDATE core_installations SET subscription_id=?,last_seen_at=?
             WHERE id=? AND user_id=? AND status='active' RETURNING id`,
          ).get(entitlement.subscription_id,now*1000,installationId,userId);
          if (!installation) return false;
          state.sqlite.prepare(
            `INSERT INTO core_license_leases
             (id,jti,token_hash,user_id,installation_id,subscription_id,plan_id,key_id,issued_at,expires_at,offline_until,created_at)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
          ).run(leaseId,leaseId,tokenHash,userId,installationId,entitlement.subscription_id,entitlement.plan_id,lease.keyId,now,expiresAt,offlineUntil,now);
          return true;
        }).immediate();
    if (!saved) return c.json({ ok: false, error: "active_installation_not_found" }, 404);
  } catch {
    return c.json({ ok: false, error: "license_lease_persistence_failed" }, 503);
  }
  return c.json({ ok: true, product: "axyron-core", token: lease.token, leaseId, keyId: lease.keyId, expiresAt, offlineUntil });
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
          "SELECT id,status,revocation_source FROM core_installations WHERE user_id=$1 AND device_id=$2 LIMIT 1",
          [userId, parsed.data.deviceId],
        )).rows[0];
        const entitlement = (await cx.query(
          `SELECT s.id AS subscription_id,e.max_devices
           FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=true
           WHERE s.user_id=$1 AND s.status='active' AND s.current_period_end > now()
             AND s.plan_id<>$2
             AND NOT EXISTS (
               SELECT 1 FROM subscription_period_revocations r
               WHERE r.subscription_id=s.id AND now()>=r.period_start AND now()<r.period_end
             )
           ORDER BY s.current_period_end DESC LIMIT 1`, [userId,FREE_PLAN_ID],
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
          if (existing.revocation_source !== "owner") return { error: "installation_revoked_by_admin" as const };
          const updated = await cx.query(
            `UPDATE core_installations SET status='active',subscription_id=$3,device_name=$4,platform=$5,
             core_version=$6,last_seen_at=$7,revoked_at=NULL,revocation_source='none' WHERE id=$1 AND user_id=$2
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
      const existing = state.sqlite.prepare("SELECT id,status,revocation_source FROM core_installations WHERE user_id=? AND device_id=? LIMIT 1").get(userId,parsed.data.deviceId) as any;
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
      ).get(userId,now.getTime(),FREE_PLAN_ID,now.getTime(),now.getTime()) as any;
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
        if (existing.revocation_source !== "owner") return { error: "installation_revoked_by_admin" as const };
        state.sqlite.prepare(
          `UPDATE core_installations SET status='active',subscription_id=?,device_name=?,platform=?,core_version=?,last_seen_at=?,revoked_at=NULL,revocation_source='none' WHERE id=? AND user_id=?`,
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
  const reason = "Revoked by installation owner";
  if (isPg()) {
    const revoked = await tx(async (cx) => {
      const result = await cx.query(
        `UPDATE core_installations SET status='revoked',revoked_at=$3,revocation_source='owner'
         WHERE id=$1 AND user_id=$2 AND status='active' RETURNING id`, [id,userId,now],
      );
      if (!result.rowCount) return false;
      const leases = await cx.query(
        "UPDATE core_license_leases SET revoked_at=$2,revoked_by=$3,revoke_reason=$4 WHERE installation_id=$1 AND revoked_at IS NULL RETURNING id",
        [id,now,userId,reason],
      );
      const grants = await cx.query(
        "UPDATE core_capability_grants SET revoked_at=$2 WHERE installation_id=$1 AND revoked_at IS NULL RETURNING id",
        [id,now],
      );
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'core.installation.revoked','core_installation',$3,$4::jsonb,$5)`,
        [randomUUID(),userId,id,JSON.stringify({ reason, revokedLeaseCount: leases.rowCount, revokedGrantCount: grants.rowCount }),now],
      );
      return true;
    });
    if (!revoked) return c.json({ ok: false, error: "installation_not_found" }, 404);
  } else {
    const revoked = state.sqlite.transaction(() => {
      const result = state.sqlite.prepare(
        "UPDATE core_installations SET status='revoked',revoked_at=?,revocation_source='owner' WHERE id=? AND user_id=? AND status='active'",
      ).run(now.getTime(),id,userId);
      if (!result.changes) return false;
      const leases = state.sqlite.prepare(
        "UPDATE core_license_leases SET revoked_at=?,revoked_by=?,revoke_reason=? WHERE installation_id=? AND revoked_at IS NULL",
      ).run(now.getTime(),userId,reason,id);
      const grants = state.sqlite.prepare(
        "UPDATE core_capability_grants SET revoked_at=? WHERE installation_id=? AND revoked_at IS NULL",
      ).run(now.getTime(),id);
      state.sqlite.prepare(
        "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?,?,?)",
      ).run(randomUUID(),userId,"core.installation.revoked","core_installation",id,
        JSON.stringify({ reason, revokedLeaseCount: leases.changes, revokedGrantCount: grants.changes }),now.getTime());
      return true;
    }).immediate();
    if (!revoked) return c.json({ ok: false, error: "installation_not_found" }, 404);
  }
  return c.json({ ok: true, installationId: id, status: "revoked", leasesRevoked: true });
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
  const effectiveLimits = clampCoreLimits(planLimitsObject, overrideLimitsObject);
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


function coreUsagePeriodKey(period: unknown, now: Date): string | null {
  const y = now.getUTCFullYear(), m = String(now.getUTCMonth() + 1).padStart(2, "0");
  const d = String(now.getUTCDate()).padStart(2, "0");
  if (period === "day") return `${y}-${m}-${d}`;
  if (period === "month") return `${y}-${m}`;
  if (period === "week") {
    const monday = new Date(Date.UTC(y, now.getUTCMonth(), now.getUTCDate()));
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    return `${monday.getUTCFullYear()}-${String(monday.getUTCMonth() + 1).padStart(2, "0")}-${String(monday.getUTCDate()).padStart(2, "0")}`;
  }
  return null;
}

function clampCoreLimits(planValue: unknown, overrideValue: unknown): Record<string, unknown> {
  const plan = decodePolicyObject(planValue);
  const override = overrideValue == null ? null : decodePolicyObject(overrideValue);
  if (!override) return plan;
  const out: Record<string, unknown> = { ...plan };
  for (const key of ["maxInstallations","maxActiveDevices","executionsPerPeriod","requestsPerPeriod","creditsPerPeriod","modelCostUsdPerPeriod","storageBytes","logRetentionDays","maxConcurrentExecutions"]) {
    if (typeof override[key] === "number" && Number.isFinite(override[key])) {
      const ceiling = typeof plan[key] === "number" && Number.isFinite(plan[key]) ? Number(plan[key]) : 0;
      out[key] = Math.min(ceiling, Number(override[key]));
    }
  }
  if (Array.isArray(override.advancedSecurityFeatures)) {
    const allowed = Array.isArray(plan.advancedSecurityFeatures) ? plan.advancedSecurityFeatures : [];
    out.advancedSecurityFeatures = override.advancedSecurityFeatures.filter((value) => allowed.includes(value));
  }
  // A per-user override cannot change the billing period or widen a plan quota.
  if (plan.period !== "day" && plan.period !== "week" && plan.period !== "month") out.period = "month";
  return out;
}

async function loadEffectiveCoreLimits(userId: string, planId: string, now: Date) {
  if (isPg()) {
    const [plan, user] = await Promise.all([
      pg().query("SELECT limits_json FROM core_plan_limits WHERE plan_id=$1 LIMIT 1", [planId]),
      pg().query("SELECT limits_json FROM core_user_limit_overrides WHERE user_id=$1 AND (expires_at IS NULL OR expires_at>$2) LIMIT 1", [userId, now]),
    ]);
    return clampCoreLimits(plan.rows[0]?.limits_json ?? {}, user.rows[0]?.limits_json ?? null);
  }
  const plan = state.sqlite.prepare("SELECT limits_json FROM core_plan_limits WHERE plan_id=? LIMIT 1").get(planId) as any;
  const user = state.sqlite.prepare("SELECT limits_json FROM core_user_limit_overrides WHERE user_id=? AND (expires_at IS NULL OR expires_at>?) LIMIT 1").get(userId, now.getTime()) as any;
  return clampCoreLimits(plan?.limits_json ?? {}, user?.limits_json ?? null);
}

core.get("/usage", async (c) => {
  const installationId = c.req.query("installationId")?.trim() || "";
  if (!z.string().uuid().safeParse(installationId).success) return c.json({ ok: false, error: "valid_installation_id_required" }, 400);
  const userId = c.get("user").id;
  const entitlement = await currentEntitlement(userId);
  if (!entitlement) return c.json({ ok: false, error: "active_core_subscription_required" }, 403);
  const installation = isPg()
    ? (await pg().query("SELECT id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1", [installationId,userId])).rows[0]
    : state.sqlite.prepare("SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1").get(installationId,userId);
  if (!installation) return c.json({ ok: false, error: "active_installation_not_found" }, 404);
  const now = new Date();
  const limits = await loadEffectiveCoreLimits(userId,String(entitlement.plan_id),now);
  const periodKey = coreUsagePeriodKey(limits.period,now);
  if (!periodKey) return c.json({ ok: false, error: "core_usage_limits_not_configured" }, 403);
  const staleBefore = new Date(now.getTime()-4*60*60_000);
  const counts = isPg()
    ? (await pg().query(
        `SELECT
          (SELECT COALESCE(SUM(request_units),0)::bigint FROM core_usage_reservations WHERE user_id=$1 AND period_key=$2) AS requests,
          (SELECT COALESCE(SUM(execution_units),0)::bigint FROM core_usage_reservations WHERE user_id=$1 AND period_key=$2) AS executions,
          (SELECT COUNT(*)::int FROM core_usage_reservations WHERE user_id=$1 AND status='reserved' AND created_at>$3) AS concurrent`,
        [userId,periodKey,staleBefore],
      )).rows[0]
    : state.sqlite.prepare(
        `SELECT
          (SELECT COALESCE(SUM(request_units),0) FROM core_usage_reservations WHERE user_id=? AND period_key=?) AS requests,
          (SELECT COALESCE(SUM(execution_units),0) FROM core_usage_reservations WHERE user_id=? AND period_key=?) AS executions,
          (SELECT COUNT(*) FROM core_usage_reservations WHERE user_id=? AND status='reserved' AND created_at>?) AS concurrent`,
      ).get(userId,periodKey,userId,periodKey,userId,staleBefore.getTime()) as any;
  const requests = Number(counts?.requests ?? 0);
  const executions = Number(counts?.executions ?? 0);
  const concurrent = Number(counts?.concurrent ?? 0);
  return c.json({
    ok: true, planId: entitlement.plan_id, installationId, period: limits.period,
    periodKey, limits,
    usage: { requests, executions, concurrent },
    remaining: {
      requests: Math.max(0,Number(limits.requestsPerPeriod ?? 0)-requests),
      executions: Math.max(0,Number(limits.executionsPerPeriod ?? 0)-executions),
      concurrentSlots: Math.max(0,Number(limits.maxConcurrentExecutions ?? 0)-concurrent),
    },
  });
});

const coreUsageReservationSchema = z.object({
  installationId: z.string().uuid(),
  agentId: z.string().trim().min(1).max(160),
  skillId: z.string().trim().min(1).max(160),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9._:-]{8,128}$/),
}).strict();

core.post("/usage/reservations", async (c) => {
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = coreUsageReservationSchema.safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const now = new Date();
  const entitlement = await currentEntitlement(userId);
  if (!entitlement) return c.json({ ok: false, error: "active_core_subscription_required" }, 403);
  const limits = await loadEffectiveCoreLimits(userId, String(entitlement.plan_id), now);
  const periodKey = coreUsagePeriodKey(limits.period, now);
  const requestsLimit = Number(limits.requestsPerPeriod);
  const executionsLimit = Number(limits.executionsPerPeriod);
  const concurrentLimit = Number(limits.maxConcurrentExecutions);
  if (!periodKey || !Number.isSafeInteger(requestsLimit) || requestsLimit <= 0
    || !Number.isSafeInteger(executionsLimit) || executionsLimit <= 0
    || !Number.isSafeInteger(concurrentLimit) || concurrentLimit <= 0) {
    return c.json({ ok: false, error: "core_usage_limits_not_configured" }, 403);
  }

  const reservationId = randomUUID();
  const staleBefore = new Date(now.getTime() - 4 * 60 * 60_000);
  try {
    const result = isPg()
      ? await tx(async (cx) => {
          await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [userId]);
          const stillEntitled = await cx.query(
            `SELECT s.id FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=true
             WHERE s.user_id=$1 AND s.plan_id=$2 AND s.status='active' AND s.current_period_end>$3
               AND NOT EXISTS (
                 SELECT 1 FROM subscription_period_revocations r
                 WHERE r.subscription_id=s.id AND $3>=r.period_start AND $3<r.period_end
               )
             LIMIT 1 FOR UPDATE OF s`,
            [userId, entitlement.plan_id, now],
          );
          if (!stillEntitled.rowCount) return { error: "active_core_subscription_required" as const };
          const installation = await cx.query(
            "SELECT id FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1",
            [parsed.data.installationId, userId],
          );
          if (!installation.rowCount) return { error: "active_installation_not_found" as const };
          const existing = await cx.query(
            "SELECT id,installation_id,agent_id,skill_id,status FROM core_usage_reservations WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1",
            [userId, parsed.data.idempotencyKey],
          );
          if (existing.rowCount) {
            const row = existing.rows[0];
            if (row.installation_id !== parsed.data.installationId || row.agent_id !== parsed.data.agentId || row.skill_id !== parsed.data.skillId) return { error: "usage_idempotency_conflict" as const };
            return { reservationId: row.id, status: row.status, deduped: true };
          }
          const counts = await cx.query(
            `SELECT
               (SELECT COALESCE(SUM(request_units),0)::bigint FROM core_usage_reservations WHERE user_id=$1 AND period_key=$2) AS requests,
               (SELECT COALESCE(SUM(execution_units),0)::bigint FROM core_usage_reservations WHERE user_id=$1 AND period_key=$2) AS executions,
               (SELECT COUNT(*)::int FROM core_usage_reservations WHERE user_id=$1 AND status='reserved' AND created_at>$3) AS concurrent`,
            [userId, periodKey, staleBefore],
          );
          const used = counts.rows[0];
          if (Number(used.requests) + 1 > requestsLimit) return { error: "request_limit_reached" as const };
          if (Number(used.executions) + 1 > executionsLimit) return { error: "execution_limit_reached" as const };
          if (Number(used.concurrent) + 1 > concurrentLimit) return { error: "concurrency_limit_reached" as const };
          await cx.query(
            `INSERT INTO core_usage_reservations
             (id,user_id,installation_id,period_key,agent_id,skill_id,request_units,execution_units,status,idempotency_key,created_at)
             VALUES($1,$2,$3,$4,$5,$6,1,1,'reserved',$7,$8)`,
            [reservationId,userId,parsed.data.installationId,periodKey,parsed.data.agentId,parsed.data.skillId,parsed.data.idempotencyKey,now],
          );
          return { reservationId, status: "reserved", deduped: false };
        })
      : state.sqlite.transaction(() => {
          state.sqlite.prepare("SELECT id FROM users WHERE id=?").get(userId);
          const stillEntitled = state.sqlite.prepare(
            `SELECT s.id FROM subscriptions s JOIN core_plan_entitlements e ON e.plan_id=s.plan_id AND e.enabled=1
             WHERE s.user_id=? AND s.plan_id=? AND s.status='active' AND s.current_period_end>?
               AND NOT EXISTS (
                 SELECT 1 FROM subscription_period_revocations r
                 WHERE r.subscription_id=s.id AND ? >= r.period_start AND ? < r.period_end
               )
             LIMIT 1`,
          ).get(userId,entitlement.plan_id,now.getTime(),now.getTime(),now.getTime());
          if (!stillEntitled) return { error: "active_core_subscription_required" as const };
          const installation = state.sqlite.prepare("SELECT id FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1").get(parsed.data.installationId,userId);
          if (!installation) return { error: "active_installation_not_found" as const };
          const existing = state.sqlite.prepare("SELECT id,installation_id,agent_id,skill_id,status FROM core_usage_reservations WHERE user_id=? AND idempotency_key=? LIMIT 1").get(userId,parsed.data.idempotencyKey) as any;
          if (existing) {
            if (existing.installation_id !== parsed.data.installationId || existing.agent_id !== parsed.data.agentId || existing.skill_id !== parsed.data.skillId) return { error: "usage_idempotency_conflict" as const };
            return { reservationId: existing.id, status: existing.status, deduped: true };
          }
          const counts = state.sqlite.prepare(
            `SELECT
               (SELECT COALESCE(SUM(request_units),0) FROM core_usage_reservations WHERE user_id=? AND period_key=?) AS requests,
               (SELECT COALESCE(SUM(execution_units),0) FROM core_usage_reservations WHERE user_id=? AND period_key=?) AS executions,
               (SELECT COUNT(*) FROM core_usage_reservations WHERE user_id=? AND status='reserved' AND created_at>?) AS concurrent`,
          ).get(userId,periodKey,userId,periodKey,userId,staleBefore.getTime()) as any;
          if (Number(counts.requests) + 1 > requestsLimit) return { error: "request_limit_reached" as const };
          if (Number(counts.executions) + 1 > executionsLimit) return { error: "execution_limit_reached" as const };
          if (Number(counts.concurrent ?? 0) + 1 > concurrentLimit) return { error: "concurrency_limit_reached" as const };
          state.sqlite.prepare(
            `INSERT INTO core_usage_reservations
             (id,user_id,installation_id,period_key,agent_id,skill_id,request_units,execution_units,status,idempotency_key,created_at)
             VALUES(?,?,?,?,?,?,1,1,'reserved',?,?)`,
          ).run(reservationId,userId,parsed.data.installationId,periodKey,parsed.data.agentId,parsed.data.skillId,parsed.data.idempotencyKey,now.getTime());
          return { reservationId, status: "reserved", deduped: false };
        }).immediate();
    if ("error" in result) return c.json({ ok: false, error: result.error }, result.error === "active_installation_not_found" ? 404 : result.error === "active_core_subscription_required" ? 403 : 409);
    return c.json({ ok: true, ...result }, result.deduped ? 200 : 201);
  } catch {
    return c.json({ ok: false, error: "usage_reservation_unavailable" }, 503);
  }
});

const coreUsageSettleSchema = z.object({
  installationId: z.string().uuid(),
  outcome: z.enum(["completed","failed","canceled"]),
}).strict();

core.post("/usage/reservations/:id/settle", async (c) => {
  const reservationId = c.req.param("id");
  if (!z.string().uuid().safeParse(reservationId).success) return c.json({ ok: false, error: "invalid_reservation_id" }, 400);
  const body = await readJsonBodySafe(c);
  if (!body.ok) return c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = coreUsageSettleSchema.safeParse(body.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id;
  const now = new Date();
  if (isPg()) {
    const result = await tx(async (cx) => {
      const locked = await cx.query(
        "SELECT id,status,outcome FROM core_usage_reservations WHERE id=$1 AND user_id=$2 AND installation_id=$3 FOR UPDATE",
        [reservationId,userId,parsed.data.installationId],
      );
      const row = locked.rows[0];
      if (!row) return "not_found";
      if (row.status !== "reserved") return row.status === parsed.data.outcome ? "deduped" : "already_settled";
      await cx.query(
        "UPDATE core_usage_reservations SET status=$2,outcome=$2,settled_at=$3 WHERE id=$1 AND status='reserved'",
        [reservationId,parsed.data.outcome,now],
      );
      return "settled";
    });
    if (result === "not_found") return c.json({ ok: false, error: "usage_reservation_not_found" }, 404);
    if (result === "already_settled") return c.json({ ok: false, error: "usage_reservation_already_settled" }, 409);
    return c.json({ ok: true, status: result });
  }
  const result = state.sqlite.transaction(() => {
    const row = state.sqlite.prepare("SELECT id,status,outcome FROM core_usage_reservations WHERE id=? AND user_id=? AND installation_id=?").get(reservationId,userId,parsed.data.installationId) as any;
    if (!row) return "not_found";
    if (row.status !== "reserved") return row.status === parsed.data.outcome ? "deduped" : "already_settled";
    state.sqlite.prepare("UPDATE core_usage_reservations SET status=?,outcome=?,settled_at=? WHERE id=? AND status='reserved'").run(parsed.data.outcome,parsed.data.outcome,now.getTime(),reservationId);
    return "settled";
  }).immediate();
  if (result === "not_found") return c.json({ ok: false, error: "usage_reservation_not_found" }, 404);
  if (result === "already_settled") return c.json({ ok: false, error: "usage_reservation_already_settled" }, 409);
  return c.json({ ok: true, status: result });
});
