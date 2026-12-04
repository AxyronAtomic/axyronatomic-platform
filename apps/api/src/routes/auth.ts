import { Hono } from "hono";
import { z } from "zod/v3";
import { and, desc, eq, gt, gte, isNull } from "drizzle-orm";
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { auditLog, authTokens, loginAttempts, sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashPassword, hashPasswordAsync, hashToken, makeToken, verifyPasswordAsync } from "../lib/auth.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { trustedClientAddress } from "../middleware/rate-limit.ts";
import { sendAuthEmail } from "../lib/email.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import { isProductionEnvironment } from "../lib/env.ts";
import { createNotificationOnce } from "../lib/notifications.ts";

async function notifySecurityEvent(input: { id: string; userId: string; kind: string; title: string; message: string; href?: string }) {
  try {
    await createNotificationOnce(input);
  } catch (error) {
    // Security notifications must never block authentication or account recovery.
    console.error("[notifications] unable to persist security event", { kind: input.kind, error: error instanceof Error ? error.message : String(error) });
  }
}

export const auth = new Hono<Authed>();

async function ensureNotificationsSchema() {
  if (isPg()) {
    await pg().query("CREATE TABLE IF NOT EXISTS user_notifications (id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind text NOT NULL,title text NOT NULL,message text NOT NULL,href text,read_at timestamptz,created_at timestamptz NOT NULL)");
    await pg().query("CREATE INDEX IF NOT EXISTS user_notifications_user_created_idx ON user_notifications(user_id,created_at DESC)");
    await pg().query("CREATE INDEX IF NOT EXISTS user_notifications_unread_idx ON user_notifications(user_id,read_at) WHERE read_at IS NULL");
  } else {
    state.sqlite.exec("CREATE TABLE IF NOT EXISTS user_notifications (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind TEXT NOT NULL,title TEXT NOT NULL,message TEXT NOT NULL,href TEXT,read_at INTEGER,created_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS user_notifications_user_created_idx ON user_notifications(user_id,created_at DESC); CREATE INDEX IF NOT EXISTS user_notifications_unread_idx ON user_notifications(user_id,read_at);");
  }
}
async function createUserNotification(userId: string, input: { kind: string; title: string; message: string; href?: string | null }) {
  await ensureNotificationsSchema();
  await createNotificationOnce({ id: "account:" + randomUUID(), userId, ...input });
}
const emailSchema = z.string().trim().toLowerCase().email().max(320);
const passwordSchema = z.string().min(8).max(200);
// Equalize password-hash work for unknown accounts to reduce login enumeration timing.
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(32).toString("hex"));
export function shouldExposeDevAuthTokens(env: Record<string, string | undefined> = process.env) {
  if (isProductionEnvironment(env)) return false;
  return (env.APP_ENV === "development" || env.APP_ENV === "test") && env.EXPOSE_DEV_AUTH_TOKENS === "true";
}
const exposeDevTokens = shouldExposeDevAuthTokens();

const OAUTH_WEB_URL = (process.env.WEB_APP_URL || "https://axyronatomic.com").replace(/\/+$/, "");
const OAUTH_API_URL = (process.env.API_PUBLIC_URL || "https://api.axyronatomic.com").replace(/\/+$/, "");
type OAuthProvider = "google" | "github";
function oauthCredentials(provider: OAuthProvider) {
  return provider === "google"
    ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET }
    : { clientId: process.env.AXYRON_GITHUB_CLIENT_ID, clientSecret: process.env.AXYRON_GITHUB_CLIENT_SECRET };
}
function oauthCallbackUrl(provider: OAuthProvider) { return OAUTH_API_URL + "/api/auth/oauth/" + provider + "/callback"; }
function oauthCookieName(provider: OAuthProvider) { return "axyron_oauth_" + provider; }
function oauthSignature(payload: string, secret: string) { return createHmac("sha256", secret).update(payload).digest("base64url"); }
function readCookie(header: string | undefined, name: string) {
  const entry = (header || "").split(";").map(v => v.trim()).find(v => v.startsWith(name + "="));
  return entry ? entry.slice(name.length + 1) : null;
}
function secureEqual(a: string, b: string) {
  const aa = Buffer.from(a); const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function clearOAuthCookie(provider: OAuthProvider) {
  return oauthCookieName(provider) + "=; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
}
async function ensureOAuthSchema() {
  if (isPg()) {
    await pg().query("CREATE TABLE IF NOT EXISTS oauth_accounts (id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id),provider text NOT NULL CHECK (provider IN ('google','github')),provider_user_id text NOT NULL,email text NOT NULL,created_at timestamptz NOT NULL,UNIQUE(provider,provider_user_id),UNIQUE(user_id,provider))");
    await pg().query("CREATE INDEX IF NOT EXISTS oauth_accounts_user_idx ON oauth_accounts(user_id)");
  } else {
    state.sqlite.exec("CREATE TABLE IF NOT EXISTS oauth_accounts (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),provider TEXT NOT NULL CHECK (provider IN ('google','github')),provider_user_id TEXT NOT NULL,email TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(provider,provider_user_id),UNIQUE(user_id,provider)); CREATE INDEX IF NOT EXISTS oauth_accounts_user_idx ON oauth_accounts(user_id);");
  }
}
function oauthFailure(c: any, provider: OAuthProvider, code: string) {
  c.header("Set-Cookie", clearOAuthCookie(provider));
  return c.redirect(OAUTH_WEB_URL + "/oauth/callback/#error=" + encodeURIComponent(code), 302);
}
const FREE_PLAN_ID = "00000000-0000-4000-8000-000000000011";
const FREE_SUBSCRIPTION_END_MS = 4102444800000; // 2100-01-01 UTC

async function ensureFreeSubscriptionPg(cx: any, userId: string, now: Date) {
  const paid = await cx.query(
    `SELECT 1 FROM subscriptions s JOIN plans p ON p.id=s.plan_id
     WHERE s.user_id=$1 AND s.status IN ('active','past_due')
       AND s.current_period_end>$2 AND p.id<>$3 LIMIT 1`,
    [userId, now, FREE_PLAN_ID],
  );
  if (paid.rowCount) return;
  await cx.query(
    "UPDATE subscriptions SET status='expired' WHERE user_id=$1 AND plan_id<>$2 AND status IN ('active','past_due') AND current_period_end<=$3",
    [userId, FREE_PLAN_ID, now],
  );
  await cx.query(
    `INSERT INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
     SELECT $1,$2,id,'active',$3,$4 FROM plans WHERE id=$5
     ON CONFLICT(id) DO NOTHING`,
    ["free:" + userId, userId, new Date(FREE_SUBSCRIPTION_END_MS), now, FREE_PLAN_ID],
  );
  const exists = await cx.query("SELECT 1 FROM subscriptions WHERE id=$1 AND user_id=$2 AND plan_id=$3", ["free:" + userId, userId, FREE_PLAN_ID]);
  if (!exists.rowCount) throw new Error("free_plan_unavailable");
}

function ensureFreeSubscriptionSqlite(userId: string, now: Date) {
  const paid = state.sqlite.prepare(
    `SELECT 1 FROM subscriptions s JOIN plans p ON p.id=s.plan_id
     WHERE s.user_id=? AND s.status IN ('active','past_due')
       AND s.current_period_end>? AND p.id<>? LIMIT 1`,
  ).get(userId, now.getTime(), FREE_PLAN_ID);
  if (paid) return;
  state.sqlite.prepare(
    "UPDATE subscriptions SET status='expired' WHERE user_id=? AND plan_id<>? AND status IN ('active','past_due') AND current_period_end<=?",
  ).run(userId, FREE_PLAN_ID, now.getTime());
  state.sqlite.prepare(
    `INSERT OR IGNORE INTO subscriptions(id,user_id,plan_id,status,current_period_end,created_at)
     SELECT ?,?,id,'active',?,? FROM plans WHERE id=?`,
  ).run("free:" + userId, userId, FREE_SUBSCRIPTION_END_MS, now.getTime(), FREE_PLAN_ID);
  const exists = state.sqlite.prepare(
    "SELECT 1 FROM subscriptions WHERE id=? AND user_id=? AND plan_id=?",
  ).get("free:" + userId, userId, FREE_PLAN_ID);
  if (!exists) throw new Error("free_plan_unavailable");
}

async function completeOAuthLogin(provider: OAuthProvider, providerUserId: string, email: string, displayName: string | null, mode: "login" | "register") {
  await ensureOAuthSchema();
  const now = new Date();
  const token = makeToken();
  const userId = randomUUID();
  const sessionId = randomUUID();
  let authenticatedUserId = "";
  const passwordHash = await hashPasswordAsync(randomBytes(48).toString("hex"));
  if (isPg()) {
    await tx(async (cx) => {
      let linked = (await cx.query("SELECT u.id,u.email,u.role,u.status FROM oauth_accounts oa JOIN users u ON u.id=oa.user_id WHERE oa.provider=$1 AND oa.provider_user_id=$2 LIMIT 1", [provider, providerUserId])).rows[0];
      if (!linked) {
        linked = (await cx.query("SELECT id,email,role,status,email_verified_at FROM users WHERE email=$1 LIMIT 1", [email])).rows[0];
        if (!linked && mode !== "register") throw new Error("oauth_account_not_found");
        if (!linked) {
          await cx.query("INSERT INTO users(id,email,display_name,password_hash,role,status,email_verified_at,terms_accepted_at,created_at,updated_at) VALUES($1,$2,$3,$4,'user','active',$5,$5,$5,$5)", [userId, email, displayName, passwordHash, now]);
          linked = { id: userId, email, role: "user", status: "active" };
        } else {
          if (linked.status !== "active") throw new Error("oauth_account_unavailable");
          // Never auto-link an OAuth identity to an existing account whose email
          // was never verified: an attacker could pre-register the victim's email
          // and keep password access after the real owner signs in with OAuth.
          if (!linked.email_verified_at) throw new Error("oauth_account_unverified");
          await cx.query("UPDATE users SET email_verified_at=COALESCE(email_verified_at,$1),updated_at=$1 WHERE id=$2", [now, linked.id]);
          if (displayName) await cx.query("UPDATE users SET display_name=COALESCE(display_name,$1) WHERE id=$2", [displayName, linked.id]);
        }
        await cx.query("INSERT INTO oauth_accounts(id,user_id,provider,provider_user_id,email,created_at) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(provider,provider_user_id) DO NOTHING", [randomUUID(), linked.id, provider, providerUserId, email, now]);
        const confirmed = (await cx.query("SELECT user_id FROM oauth_accounts WHERE provider=$1 AND provider_user_id=$2", [provider, providerUserId])).rows[0];
        if (!confirmed || confirmed.user_id !== linked.id) throw new Error("oauth_identity_conflict");
      }
      if (linked.status !== "active") throw new Error("oauth_account_unavailable");
      await ensureFreeSubscriptionPg(cx, String(linked.id), now);
      authenticatedUserId = String(linked.id);
      await cx.query("INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES($1,$2,$3,$4,$5)", [sessionId, linked.id, hashToken(token), new Date(now.getTime() + 7 * 86400_000), now]);
      await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.oauth_login','user',$2,$3::jsonb,$4)", [randomUUID(), linked.id, JSON.stringify({ provider }), now]);
    });
  } else {
    state.sqlite.transaction(() => {
      let linked = state.sqlite.prepare("SELECT u.id,u.email,u.role,u.status FROM oauth_accounts oa JOIN users u ON u.id=oa.user_id WHERE oa.provider=? AND oa.provider_user_id=? LIMIT 1").get(provider, providerUserId) as any;
      if (!linked) {
        linked = state.sqlite.prepare("SELECT id,email,role,status,email_verified_at FROM users WHERE email=? LIMIT 1").get(email) as any;
        if (!linked && mode !== "register") throw new Error("oauth_account_not_found");
        if (!linked) {
          state.sqlite.prepare("INSERT INTO users(id,email,display_name,password_hash,role,status,email_verified_at,terms_accepted_at,created_at,updated_at) VALUES(?,?,?,?, 'user','active',?,?,?,?)")
            .run(userId, email, displayName, passwordHash, now.getTime(), now.getTime(), now.getTime(), now.getTime());
          linked = { id: userId, email, role: "user", status: "active" };
        } else {
          if (linked.status !== "active") throw new Error("oauth_account_unavailable");
          if (!linked.email_verified_at) throw new Error("oauth_account_unverified");
          state.sqlite.prepare("UPDATE users SET email_verified_at=COALESCE(email_verified_at,?),updated_at=? WHERE id=?").run(now.getTime(), now.getTime(), linked.id);
          if (displayName) state.sqlite.prepare("UPDATE users SET display_name=COALESCE(display_name,?) WHERE id=?").run(displayName, linked.id);
        }
        state.sqlite.prepare("INSERT OR IGNORE INTO oauth_accounts(id,user_id,provider,provider_user_id,email,created_at) VALUES(?,?,?,?,?,?)").run(randomUUID(), linked.id, provider, providerUserId, email, now.getTime());
        const confirmed = state.sqlite.prepare("SELECT user_id FROM oauth_accounts WHERE provider=? AND provider_user_id=?").get(provider, providerUserId) as any;
        if (!confirmed || confirmed.user_id !== linked.id) throw new Error("oauth_identity_conflict");
      }
      if (linked.status !== "active") throw new Error("oauth_account_unavailable");
      ensureFreeSubscriptionSqlite(String(linked.id), now);
      authenticatedUserId = String(linked.id);
      state.sqlite.prepare("INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES(?,?,?,?,?)").run(sessionId, linked.id, hashToken(token), now.getTime() + 7 * 86400_000, now.getTime());
      state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'user.oauth_login','user',?,?,?)").run(randomUUID(), linked.id, linked.id, JSON.stringify({ provider }), now.getTime());
    }).immediate();
  }
  return { token, userId: authenticatedUserId, sessionId };
}
auth.get("/oauth/:provider", async (c) => {
  const provider = c.req.param("provider") as OAuthProvider;
  if (provider !== "google" && provider !== "github") return c.json({ ok: false, error: "oauth_provider_not_supported" }, 404);
  const credentials = oauthCredentials(provider);
  if (!credentials.clientId || !credentials.clientSecret) return c.json({ ok: false, error: "oauth_provider_not_configured" }, 503);
  const mode = c.req.query("mode") === "register" ? "register" : "login";
  if (mode === "register" && c.req.query("terms") !== "1") return c.json({ ok: false, error: "terms_acceptance_required" }, 400);
  const stateValue = makeToken();
  const verifier = makeToken();
  const payload = Buffer.from(JSON.stringify({ state: stateValue, verifier, mode, issuedAt: Date.now() })).toString("base64url");
  c.header("Set-Cookie", oauthCookieName(provider) + "=" + payload + "." + oauthSignature(payload, credentials.clientSecret) + "; Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=600");
  const params = new URLSearchParams({ client_id: credentials.clientId, redirect_uri: oauthCallbackUrl(provider), response_type: "code", state: stateValue, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" });
  if (provider === "google") {
    params.set("scope", "openid email profile"); params.set("prompt", "select_account");
    return c.redirect("https://accounts.google.com/o/oauth2/v2/auth?" + params.toString(), 302);
  }
  params.set("scope", "read:user user:email");
  return c.redirect("https://github.com/login/oauth/authorize?" + params.toString(), 302);
});
auth.get("/oauth/:provider/callback", async (c) => {
  const provider = c.req.param("provider") as OAuthProvider;
  if (provider !== "google" && provider !== "github") return c.json({ ok: false, error: "oauth_provider_not_supported" }, 404);
  const credentials = oauthCredentials(provider);
  if (!credentials.clientId || !credentials.clientSecret) return oauthFailure(c, provider, "provider_not_configured");
  const cookie = readCookie(c.req.header("cookie"), oauthCookieName(provider));
  const pieces = (cookie || "").split(".");
  const payload = pieces[0]; const signature = pieces[1];
  if (!payload || !signature || !secureEqual(signature, oauthSignature(payload, credentials.clientSecret))) return oauthFailure(c, provider, "invalid_oauth_state");
  let flow: { state: string; verifier: string; mode: "login" | "register"; issuedAt: number };
  try { flow = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return oauthFailure(c, provider, "invalid_oauth_state"); }
  if (typeof flow.state !== "string" || typeof flow.verifier !== "string" || !flow.state || !flow.verifier || !["login", "register"].includes(flow.mode) || !Number.isFinite(flow.issuedAt) || Date.now() - flow.issuedAt > 600000 || Date.now() < flow.issuedAt) return oauthFailure(c, provider, "expired_oauth_state");
  if (!secureEqual(String(c.req.query("state") || ""), flow.state)) return oauthFailure(c, provider, "invalid_oauth_state");
  if (c.req.query("error") || !c.req.query("code")) return oauthFailure(c, provider, "oauth_cancelled");
  try {
    const tokenResponse = await fetch(provider === "google" ? "https://oauth2.googleapis.com/token" : "https://github.com/login/oauth/access_token", {
      method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({ client_id: credentials.clientId, client_secret: credentials.clientSecret, code: c.req.query("code")!, redirect_uri: oauthCallbackUrl(provider), grant_type: "authorization_code", code_verifier: flow.verifier }),
    });
    const tokenData = await tokenResponse.json() as any;
    if (!tokenResponse.ok || !tokenData.access_token) return oauthFailure(c, provider, "oauth_token_exchange_failed");
    let providerUserId = ""; let email = ""; let displayName: string | null = null;
    if (provider === "google") {
      const response = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: "Bearer " + tokenData.access_token } });
      const profile = await response.json() as any;
      if (!response.ok || profile.email_verified !== true || !profile.sub || !profile.email) return oauthFailure(c, provider, "provider_email_not_verified");
      providerUserId = String(profile.sub); email = String(profile.email).trim().toLowerCase();
      displayName = typeof profile.name === "string" ? profile.name.slice(0, 80) : null;
    } else {
      const headers = { authorization: "Bearer " + tokenData.access_token, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "AXYRON-ATOMIC" };
      const results = await Promise.all([fetch("https://api.github.com/user", { headers }), fetch("https://api.github.com/user/emails", { headers })]);
      const profile = await results[0].json() as any; const emails = await results[1].json() as any;
      const primary = Array.isArray(emails) ? emails.find((item: any) => item.primary && item.verified) : null;
      if (!results[0].ok || !results[1].ok || !profile.id || !primary?.email) return oauthFailure(c, provider, "provider_email_not_verified");
      providerUserId = String(profile.id); email = String(primary.email).trim().toLowerCase();
      displayName = typeof profile.name === "string" ? profile.name.slice(0, 80) : (typeof profile.login === "string" ? profile.login.slice(0, 80) : null);
    }
    if (!email || email.length > 320) return oauthFailure(c, provider, "provider_email_invalid");
    const oauthSession = await completeOAuthLogin(provider, providerUserId, email, displayName, flow.mode);
    await notifySecurityEvent({ id: "security:oauth-login:" + oauthSession.sessionId, userId: oauthSession.userId, kind: "login_success", title: "Nuevo inicio de sesión", message: "Se inició sesión correctamente con " + (provider === "google" ? "Google" : "GitHub") + ". Si no reconoces esta actividad, cambia tu contraseña.", href: "/app/account" });
    c.header("Set-Cookie", clearOAuthCookie(provider));
    return c.redirect(OAUTH_WEB_URL + "/oauth/callback/#token=" + encodeURIComponent(oauthSession.token), 302);
  } catch (error) {
    const code = error instanceof Error && ["oauth_account_not_found", "oauth_account_unavailable", "oauth_account_unverified", "oauth_identity_conflict"].includes(error.message) ? error.message : "oauth_authentication_failed";
    return oauthFailure(c, provider, code);
  }
});


function createAuthTokenSqlite(userId: string, kind: "email_verify" | "password_reset", ttlMs: number) {
  const token = makeToken();
  const now = new Date();
  state.db.insert(authTokens).values({ id: randomUUID(), userId, kind, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + ttlMs), createdAt: now }).run();
  return token;
}
async function createAuthTokenPg(userId: string, kind: "email_verify" | "password_reset", ttlMs: number) {
  const token = makeToken();
  const now = new Date();
  await pg().query(`INSERT INTO auth_tokens(id,user_id,kind,token_hash,expires_at,created_at) VALUES($1,$2,$3,$4,$5,$6)`, [randomUUID(), userId, kind, hashToken(token), new Date(now.getTime()+ttlMs), now]);
  return token;
}

auth.post("/register", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ displayName: z.string().trim().min(1).max(80).optional(), email: emailSchema, password: passwordSchema, acceptTerms: z.literal(true) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const email = parsed.data.email; const now = new Date(); const id = randomUUID();
  if (isPg()) {
    const ex = await pg().query(`SELECT id FROM users WHERE email=$1 LIMIT 1`, [email]);
    if (ex.rowCount) return c.json({ ok: false, error: "email_exists", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    const token = makeToken();
    const passwordHash = await hashPasswordAsync(parsed.data.password);
    try {
      await tx(async (cx) => {
        await cx.query(`INSERT INTO users(id,email,display_name,password_hash,role,status,terms_accepted_at,created_at,updated_at) VALUES($1,$2,$3,$4,'user','active',$5,$5,$5)`, [id, email, parsed.data.displayName ?? null, passwordHash, now]);
        await ensureFreeSubscriptionPg(cx, id, now);
        await cx.query(`INSERT INTO auth_tokens(id,user_id,kind,token_hash,expires_at,created_at) VALUES($1,$2,'email_verify',$3,$4,$5)`, [randomUUID(), id, hashToken(token), new Date(now.getTime()+24*3600_000), now]);
        await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.registered','user',$2,$3::jsonb,$4)`, [randomUUID(), id, JSON.stringify({ emailVerificationPending: true }), now]);
      });
    } catch (error) {
      const pgError = error as { code?: string; constraint?: string };
      // The preflight SELECT is advisory; the UNIQUE constraint is the race-safe authority.
      if (pgError.code === "23505" && pgError.constraint === "users_email_key") {
        return c.json({ ok: false, error: "email_exists", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
      }
      throw error;
    }
    await createUserNotification(id, { kind: "welcome", title: "Bienvenido a AXYRON ATOMIC", message: "Tu espacio privado está listo. Completa la verificación de correo para proteger tu cuenta.", href: "/app/account" });
  const delivery = await sendAuthEmail({ to: email, token, kind: "email_verify" });
    return c.json({ ok: true, user: { id, email }, emailVerification: { required: true, delivery, ...(exposeDevTokens ? { devToken: token } : {}) }, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
  }
  if (state.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get()) return c.json({ ok: false, error: "email_exists", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  const token = makeToken();
  const passwordHash = await hashPasswordAsync(parsed.data.password);
  state.sqlite.transaction(() => {
    state.db.insert(users).values({ id, email, displayName: parsed.data.displayName ?? null, passwordHash, role: "user", status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
    ensureFreeSubscriptionSqlite(id, now);
    state.db.insert(authTokens).values({ id: randomUUID(), userId: id, kind: "email_verify", tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + 24 * 3600_000), createdAt: now }).run();
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: id, action: "user.registered", targetType: "user", targetId: id, metaJson: JSON.stringify({ emailVerificationPending: true }), createdAt: now }).run();
  }).immediate();
  await createUserNotification(id, { kind: "welcome", title: "Bienvenido a AXYRON ATOMIC", message: "Tu espacio privado está listo. Completa la verificación de correo para proteger tu cuenta.", href: "/app/account" });
  const delivery = await sendAuthEmail({ to: email, token, kind: "email_verify" });
  return c.json({ ok: true, user: { id, email }, emailVerification: { required: true, delivery, ...(exposeDevTokens ? { devToken: token } : {}) }, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});


auth.post("/email-verification/request", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ email: emailSchema }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const exposeDevTokens = shouldExposeDevAuthTokens(process.env as Record<string, string | undefined>);
  if (isPg()) {
    const user = (await pg().query(`SELECT id,email,email_verified_at FROM users WHERE email=$1 LIMIT 1`, [parsed.data.email])).rows[0];
    if (user && !user.email_verified_at) {
      const token = await createAuthTokenPg(user.id, "email_verify", 24 * 60 * 60_000);
      await sendAuthEmail({ to: user.email, token, kind: "email_verify" });
      return c.json({ ok: true, ...(exposeDevTokens ? { devToken: token } : {}) });
    }
    return c.json({ ok: true });
  }
  const user = state.db.select().from(users).where(eq(users.email, parsed.data.email)).get();
  if (user && !user.emailVerifiedAt) {
    const token = createAuthTokenSqlite(user.id, "email_verify", 24 * 60 * 60_000);
    await sendAuthEmail({ to: user.email, token, kind: "email_verify" });
    return c.json({ ok: true, ...(exposeDevTokens ? { devToken: token } : {}) });
  }
  return c.json({ ok: true });
});

auth.post("/verify-email", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ token: z.string().min(10).max(512) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  if (isPg()) {
    const verified = await tx(async (cx) => {
      const now = new Date();
      const rec = (await cx.query(`UPDATE auth_tokens SET used_at=$1 WHERE token_hash=$2 AND kind='email_verify' AND expires_at>$1 AND used_at IS NULL RETURNING user_id`, [now, hashToken(parsed.data.token)])).rows[0];
      if (!rec) return null;
      const updated = await cx.query(`UPDATE users SET email_verified_at=$1, updated_at=$1 WHERE id=$2 RETURNING id`, [now, rec.user_id]);
      if (updated.rowCount !== 1) throw new Error("auth_token_user_missing");
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,created_at) VALUES($1,$2,'user.email_verified','user',$2,$3)`, [randomUUID(), rec.user_id, now]);
      return true;
    });
    if (!verified) return c.json({ ok: false, error: "invalid_or_expired", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    return c.json({ ok: true });
  }
  const verified = state.sqlite.transaction(() => {
    const now = new Date();
    const rec = state.db.select().from(authTokens).where(and(eq(authTokens.tokenHash, hashToken(parsed.data.token)), eq(authTokens.kind, "email_verify"), gt(authTokens.expiresAt, now), isNull(authTokens.usedAt))).get();
    if (!rec) return false;
    const consumed = state.db.update(authTokens).set({ usedAt: now }).where(and(eq(authTokens.id, rec.id), isNull(authTokens.usedAt))).run();
    if (Number((consumed as any)?.changes ?? 0) !== 1) return null;
    const updated = state.db.update(users).set({ emailVerifiedAt: now, updatedAt: now }).where(eq(users.id, rec.userId)).run();
    if (Number((updated as any)?.changes ?? 0) !== 1) throw new Error("auth_token_user_missing");
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: rec.userId, action: "user.email_verified", targetType: "user", targetId: rec.userId, createdAt: now }).run();
    return true;
  }).immediate();
  if (!verified) return c.json({ ok: false, error: "invalid_or_expired", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  return c.json({ ok: true });
});

auth.post("/password-reset/request", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ email: emailSchema }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const response = { ok: true };
  if (isPg()) {
    const u = await pg().query(`SELECT id FROM users WHERE email=$1 LIMIT 1`, [parsed.data.email]);
    if (!u.rowCount) return c.json(response);
    const token = makeToken();
    const now = new Date();
    await tx(async (cx) => {
      const lockedUser = await cx.query("SELECT id FROM users WHERE id=$1 FOR UPDATE", [u.rows[0].id]);
      if (lockedUser.rowCount !== 1) throw new Error("auth_token_user_missing");
      // Only the newest outstanding reset link remains usable for this account.
      await cx.query(
        `UPDATE auth_tokens SET used_at=$1
         WHERE user_id=$2 AND kind='password_reset' AND used_at IS NULL`,
        [now, u.rows[0].id],
      );
      await cx.query(
        `INSERT INTO auth_tokens(id,user_id,kind,token_hash,expires_at,created_at)
         VALUES($1,$2,'password_reset',$3,$4,$5)`,
        [randomUUID(), u.rows[0].id, hashToken(token), new Date(now.getTime() + 30 * 60_000), now],
      );
      await cx.query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,created_at)
         VALUES($1,$2,'user.password_reset_requested','user',$2,$3)`,
        [randomUUID(), u.rows[0].id, now],
      );
    });
    await sendAuthEmail({ to: parsed.data.email, token, kind: "password_reset" });
    return c.json({ ...response, ...(exposeDevTokens ? { devToken: token } : {}) });
  }
  const user = state.db.select().from(users).where(eq(users.email, parsed.data.email)).get();
  if (!user) return c.json(response);
  const token = makeToken();
  const now = new Date();
  state.sqlite.transaction(() => {
    state.db.update(authTokens).set({ usedAt: now })
      .where(and(eq(authTokens.userId, user.id), eq(authTokens.kind, "password_reset"), isNull(authTokens.usedAt))).run();
    state.db.insert(authTokens).values({
      id: randomUUID(), userId: user.id, kind: "password_reset", tokenHash: hashToken(token),
      expiresAt: new Date(now.getTime() + 30 * 60_000), createdAt: now,
    }).run();
    state.db.insert(auditLog).values({
      id: randomUUID(), actorUserId: user.id, action: "user.password_reset_requested",
      targetType: "user", targetId: user.id, createdAt: now,
    }).run();
  }).immediate();
  await sendAuthEmail({ to: parsed.data.email, token, kind: "password_reset" });
  return c.json({ ...response, ...(exposeDevTokens ? { devToken: token } : {}) });
});

auth.post("/password-reset/confirm", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ token: z.string().min(10).max(512), password: passwordSchema }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const passwordHash = await hashPasswordAsync(parsed.data.password);
  if (isPg()) {
    const ok = await tx(async (cx) => {
      const now = new Date();
      const rec = (await cx.query(`UPDATE auth_tokens SET used_at=$1 WHERE token_hash=$2 AND kind='password_reset' AND expires_at>$1 AND used_at IS NULL RETURNING *`, [now, hashToken(parsed.data.token)])).rows[0];
      if (!rec) return null;
      const updated = await cx.query(`UPDATE users SET password_hash=$1, updated_at=$2 WHERE id=$3 RETURNING id`, [passwordHash, now, rec.user_id]);
      if (updated.rowCount !== 1) throw new Error("auth_token_user_missing");
      await cx.query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, rec.user_id]);
      await cx.query(`INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,created_at) VALUES($1,$2,'user.password_reset_completed','user',$2,$3)`, [randomUUID(), rec.user_id, now]);
      return rec;
    });
    if (!ok) return c.json({ ok: false, error: "invalid_or_expired", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
    await notifySecurityEvent({ id: "security:password-reset:" + ok.id, userId: String(ok.user_id), kind: "password_reset", title: "Contraseña actualizada", message: "Tu contraseña fue restablecida y las sesiones anteriores se revocaron. Si no reconoces este cambio, contacta con soporte.", href: "/app/account" });
    return c.json({ ok: true });
  }
  const resetInfo = state.sqlite.transaction(() => {
    const now = new Date();
    const rec = state.db.select().from(authTokens).where(and(eq(authTokens.tokenHash, hashToken(parsed.data.token)), eq(authTokens.kind, "password_reset"), gt(authTokens.expiresAt, now), isNull(authTokens.usedAt))).get();
    if (!rec) return false;
    const consumed = state.db.update(authTokens).set({ usedAt: now }).where(and(eq(authTokens.id, rec.id), isNull(authTokens.usedAt))).run();
    if (Number((consumed as any)?.changes ?? 0) !== 1) return false;
    const updated = state.db.update(users).set({ passwordHash, updatedAt: now }).where(eq(users.id, rec.userId)).run();
    if (Number((updated as any)?.changes ?? 0) !== 1) throw new Error("auth_token_user_missing");
    state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, rec.userId), isNull(sessions.revokedAt))).run();
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: rec.userId, action: "user.password_reset_completed", targetType: "user", targetId: rec.userId, createdAt: now }).run();
    return { userId: rec.userId, eventId: rec.id };
  }).immediate();
  if (!resetInfo) return c.json({ ok: false, error: "invalid_or_expired", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  await notifySecurityEvent({ id: "security:password-reset:" + resetInfo.eventId, userId: String(resetInfo.userId), kind: "password_reset", title: "Contraseña actualizada", message: "Tu contraseña fue restablecida y las sesiones anteriores se revocaron. Si no reconoces este cambio, contacta con soporte.", href: "/app/account" });
  return c.json({ ok: true });
});

auth.post("/login", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ email: emailSchema, password: z.string().min(1).max(200) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const email = parsed.data.email;
  const ip = trustedClientAddress(c) ?? "unavailable";
  const now = new Date();
  const since = new Date(now.getTime() - 15 * 60_000);

  // Administrative IP blocks are enforced before credential verification.
  // "unavailable" is never blockable because it is not a trustworthy client address.
  if (ip !== "unavailable") {
    const blocked = isPg()
      ? (await pg().query("SELECT id FROM admin_ip_blocks WHERE ip=$1 LIMIT 1", [ip])).rowCount === 1
      : !!state.sqlite.prepare("SELECT id FROM admin_ip_blocks WHERE ip=? LIMIT 1").get(ip);
    if (blocked) {
      return c.json({ ok: false, error: "access_temporarily_blocked" }, 403);
    }
  }

  const user: any = isPg()
    ? (await pg().query("SELECT * FROM users WHERE email=$1 LIMIT 1", [email])).rows[0]
    : state.db.select().from(users).where(eq(users.email, email)).get();
  const passwordMatches = await verifyPasswordAsync(parsed.data.password, user?.password_hash ?? user?.passwordHash ?? DUMMY_PASSWORD_HASH);
  const credentialsOk = !!user && passwordMatches && user.status === "active";
  const authenticated = credentialsOk && !!(user.email_verified_at ?? user.emailVerifiedAt);
  const token = authenticated ? makeToken() : null;
  const sessionId = authenticated ? randomUUID() : null;

  // Serialize attempts per normalized account and client address. A
  // distributed attacker must not be able to lock a legitimate account out.
  // The endpoint's IP rate limit remains the primary brute-force control.
  const outcome = isPg()
    ? await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`login:${email}:${ip}`]);
        const fails = await cx.query(
          "SELECT id FROM login_attempts WHERE email=$1 AND ip=$2 AND ok=false AND created_at >= $3 LIMIT 10",
          [email, ip, since],
        );
        if ((fails.rowCount ?? 0) >= 10) return { rateLimited: true };
        await cx.query(
          "INSERT INTO login_attempts(id,email,ip,ok,created_at) VALUES($1,$2,$3,$4,$5)",
          [randomUUID(), email, ip, authenticated, now],
        );
        if (!authenticated || !token || !sessionId) return { rateLimited: false };
        await ensureFreeSubscriptionPg(cx, String(user.id), now);
        await cx.query(
          "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES($1,$2,$3,$4,$5)",
          [sessionId, user.id, hashToken(token), new Date(now.getTime() + 7 * 86400_000), now],
        );
        return { rateLimited: false };
      })
    : state.sqlite.transaction(() => {
        const fails = state.db.select({ id: loginAttempts.id }).from(loginAttempts)
          .where(and(eq(loginAttempts.email, email), eq(loginAttempts.ip, ip), eq(loginAttempts.ok, false), gte(loginAttempts.createdAt, since)))
          .limit(10).all();
        if (fails.length >= 10) return { rateLimited: true };
        state.db.insert(loginAttempts).values({
          id: randomUUID(), email, ip, ok: authenticated, createdAt: now,
        }).run();
        if (!authenticated || !token || !sessionId) return { rateLimited: false };
        ensureFreeSubscriptionSqlite(String(user.id), now);
        state.db.insert(sessions).values({
          id: sessionId, userId: user.id, tokenHash: hashToken(token),
          expiresAt: new Date(now.getTime() + 7 * 86400_000), createdAt: now,
        }).run();
        return { rateLimited: false };
      }).immediate();

  if (outcome.rateLimited) {
    if (user?.id && (user.email_verified_at ?? user.emailVerifiedAt)) {
      const window = Math.floor(now.getTime() / 900_000);
      const fingerprint = createHash("sha256").update(email + "|" + ip + "|" + window).digest("hex");
      await notifySecurityEvent({ id: "security:login-suspicious:" + fingerprint, userId: String(user.id), kind: "suspicious_login_attempts", title: "Intentos de acceso sospechosos", message: "Se detectaron múltiples intentos de inicio de sesión fallidos para tu cuenta. Si no fuiste tú, cambia tu contraseña.", href: "/app/account" });
    }
    return c.json({ ok: false, error: "rate_limited", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 429);
  }
  if (!authenticated || !token) return c.json({ ok: false, error: "invalid_credentials", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 401);
  await notifySecurityEvent({ id: "security:login:" + sessionId, userId: String(user.id), kind: "login_success", title: "Nuevo inicio de sesión", message: "Se inició sesión correctamente en tu cuenta. Si no reconoces esta actividad, cambia tu contraseña.", href: "/app/account" });
  return c.json({ ok: true, token, user: { id: user.id, email: user.email, role: user.role } });
});

auth.post("/logout", requireAuth, async (c) => {
  const now = new Date();
  const sessionId = c.get("sessionId");
  if (isPg()) {
    await pg().query("UPDATE sessions SET revoked_at=$1 WHERE id=$2", [now, sessionId]);
    await pg().query(
      "UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id IN (SELECT family_id FROM core_service_refresh_tokens WHERE session_id=$1)",
      [sessionId, now],
    );
  } else {
    state.db.update(sessions).set({ revokedAt: now }).where(eq(sessions.id, sessionId)).run();
    state.sqlite.prepare(
      "UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE family_id IN (SELECT family_id FROM core_service_refresh_tokens WHERE session_id=?)",
    ).run(now.getTime(), sessionId);
  }
  return c.json({ ok: true });
});

auth.get("/sessions", requireAuth, async (c) => {
  const user = c.get("user") as any;
  if (isPg()) {
    const result = await pg().query(
      `SELECT id, created_at, expires_at, revoked_at FROM sessions WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 100`,
      [user.id],
    );
    return c.json({ ok: true, sessions: result.rows.map((row: any) => ({ ...row, current: row.id === c.get("sessionId") })) });
  }
  const rows = state.db.select({
    id: sessions.id,
    createdAt: sessions.createdAt,
    expiresAt: sessions.expiresAt,
    revokedAt: sessions.revokedAt,
  }).from(sessions).where(eq(sessions.userId, user.id)).orderBy(desc(sessions.createdAt), desc(sessions.id)).limit(100).all();
  return c.json({ ok: true, sessions: rows.map((row: any) => ({ ...row, current: row.id === c.get("sessionId") })) });
});

auth.delete("/sessions/:id", requireAuth, async (c) => {
  const user = c.get("user") as any;
  const sessionId = c.req.param("id");
  const currentSessionId = c.get("sessionId");
  if (!sessionId || sessionId.length > 128) return c.json({ ok: false, error: "invalid_session" }, 400);
  let revoked = false;
  if (isPg()) {
    const result = await pg().query(
      "UPDATE sessions SET revoked_at=$1 WHERE id=$2 AND user_id=$3 AND revoked_at IS NULL RETURNING id",
      [new Date(), sessionId, user.id],
    );
    revoked = result.rowCount === 1;
  } else {
    const result = state.db.update(sessions).set({ revokedAt: new Date() })
      .where(and(eq(sessions.id, sessionId), eq(sessions.userId, user.id), isNull(sessions.revokedAt))).run();
    revoked = Number((result as any)?.changes ?? 0) === 1;
  }
  if (!revoked) return c.json({ ok: false, error: "session_not_found_or_revoked" }, 404);
  const now = new Date();
  if (isPg()) {
    await pg().query(
      "UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE family_id IN (SELECT family_id FROM core_service_refresh_tokens WHERE session_id=$1)",
      [sessionId, now],
    );
  } else {
    state.sqlite.prepare(
      "UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE family_id IN (SELECT family_id FROM core_service_refresh_tokens WHERE session_id=?)",
    ).run(now.getTime(), sessionId);
  }
  await notifySecurityEvent({
    id: "security:session-revoked:" + sessionId,
    userId: user.id,
    kind: "session_revoked",
    title: "Sesión cerrada",
    message: "Se cerró una sesión de tu cuenta desde el centro de seguridad. Si no reconoces esta acción, cambia tu contraseña.",
    href: "/app/account#sessions",
  });
  return c.json({ ok: true, current: sessionId === currentSessionId });
});

auth.post("/logout-all", requireAuth, async (c) => {
  const user = c.get("user") as any;
  const now = new Date();
  let revokedCount = 0;
  if (isPg()) {
    const result = await pg().query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL RETURNING id`, [now, user.id]);
    revokedCount = result.rowCount ?? 0;
    await pg().query("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,$2) WHERE user_id=$1", [user.id, now]);
  } else {
    const result = state.db.update(sessions).set({ revokedAt: now })
      .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt))).run();
    revokedCount = Number((result as any)?.changes ?? 0);
    state.sqlite.prepare("UPDATE core_service_refresh_tokens SET revoked_at=COALESCE(revoked_at,?) WHERE user_id=?").run(now.getTime(), user.id);
  }
  if (revokedCount > 0) {
    await notifySecurityEvent({
      id: "security:logout-all:" + randomUUID(),
      userId: user.id,
      kind: "sessions_revoked",
      title: "Todas las sesiones fueron cerradas",
      message: "Se cerraron todas las sesiones activas de tu cuenta. Si no reconoces esta acción, restablece tu contraseña.",
      href: "/auth/login",
    });
  }
  return c.json({ ok: true, revokedCount });
});

auth.get("/me", requireAuth, async (c) => {
  const u = c.get("user") as any;
  return c.json({ ok: true, user: { id: u.id, email: u.email, displayName: u.displayName ?? u.display_name ?? null, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt ?? u.email_verified_at, createdAt: u.createdAt ?? u.created_at } });
});


auth.get("/notifications", requireAuth, async (c) => {
  await ensureNotificationsSchema();
  const user = c.get("user") as any;
  if (isPg()) {
    const result = await pg().query("SELECT id,kind,title,message,href,read_at AS \"readAt\",created_at AS \"createdAt\" FROM user_notifications WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 50", [user.id]);
    const unread = await pg().query("SELECT COUNT(*)::int AS count FROM user_notifications WHERE user_id=$1 AND read_at IS NULL", [user.id]);
    return c.json({ ok: true, notifications: result.rows, unreadCount: unread.rows[0]?.count ?? 0 });
  }
  const rows = state.sqlite.prepare("SELECT id,kind,title,message,href,read_at AS readAt,created_at AS createdAt FROM user_notifications WHERE user_id=? ORDER BY created_at DESC,id DESC LIMIT 50").all(user.id);
  const unread = state.sqlite.prepare("SELECT COUNT(*) AS count FROM user_notifications WHERE user_id=? AND read_at IS NULL").get(user.id) as any;
  return c.json({ ok: true, notifications: rows, unreadCount: Number(unread?.count ?? 0) });
});

auth.post("/notifications/:id/read", requireAuth, async (c) => {
  await ensureNotificationsSchema();
  const user = c.get("user") as any;
  const now = new Date();
  let changed = false;
  if (isPg()) {
    const result = await pg().query("UPDATE user_notifications SET read_at=$1 WHERE id=$2 AND user_id=$3 AND read_at IS NULL RETURNING id", [now,c.req.param("id"),user.id]);
    changed = (result.rowCount ?? 0) === 1;
    if (!changed) {
      const existing = await pg().query("SELECT id FROM user_notifications WHERE id=$1 AND user_id=$2 LIMIT 1", [c.req.param("id"),user.id]);
      if (!existing.rowCount) return c.json({ ok: false, error: "notification_not_found" }, 404);
    }
  } else {
    const result = state.sqlite.prepare("UPDATE user_notifications SET read_at=? WHERE id=? AND user_id=? AND read_at IS NULL").run(now.getTime(),c.req.param("id"),user.id);
    changed = Number(result.changes ?? 0) === 1;
    if (!changed) {
      const existing = state.sqlite.prepare("SELECT id FROM user_notifications WHERE id=? AND user_id=? LIMIT 1").get(c.req.param("id"),user.id);
      if (!existing) return c.json({ ok: false, error: "notification_not_found" }, 404);
    }
  }
  return c.json({ ok: true, changed });
});

auth.post("/notifications/read-all", requireAuth, async (c) => {
  await ensureNotificationsSchema();
  const user = c.get("user") as any;
  const now = new Date();
  let updatedCount = 0;
  if (isPg()) {
    const result = await pg().query("UPDATE user_notifications SET read_at=$1 WHERE user_id=$2 AND read_at IS NULL RETURNING id", [now,user.id]);
    updatedCount = result.rowCount ?? result.rows.length;
  } else {
    const result = state.sqlite.prepare("UPDATE user_notifications SET read_at=? WHERE user_id=? AND read_at IS NULL").run(now.getTime(),user.id);
    updatedCount = Number(result.changes ?? 0);
  }
  return c.json({ ok: true, updatedCount });
});
auth.get("/activity", requireAuth, async (c) => {
  const user = c.get("user") as any;
  if (isPg()) {
    const result = await pg().query(
      `SELECT action, target_type, target_id, created_at
       FROM audit_log WHERE actor_user_id=$1
       ORDER BY created_at DESC LIMIT 100`,
      [user.id],
    );
    return c.json({ ok: true, activity: result.rows });
  }
  const rows = state.db.select({
    action: auditLog.action,
    targetType: auditLog.targetType,
    targetId: auditLog.targetId,
    createdAt: auditLog.createdAt,
  }).from(auditLog)
    .where(eq(auditLog.actorUserId, user.id))
    .orderBy(desc(auditLog.createdAt))
    .limit(100)
    .all();
  return c.json({ ok: true, activity: rows });
});


auth.patch("/profile", requireAuth, async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ displayName: z.string().trim().min(1).max(80) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_profile", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const user = c.get("user") as any;
  const now = new Date();
  if (isPg()) {
    const result = await pg().query(
      `UPDATE users SET display_name=$1,updated_at=$2 WHERE id=$3 RETURNING id,email,display_name`,
      [parsed.data.displayName, now, user.id],
    );
    if (!result.rowCount) return c.json({ ok: false, error: "user_not_found", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 404);
    await pg().query(
      `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'user.profile_updated','user',$2,$3::jsonb,$4)`,
      [randomUUID(), user.id, JSON.stringify({ fields: ["displayName"] }), now],
    );
    await createUserNotification(user.id, { kind: "account", title: "Perfil actualizado", message: "Los cambios de tu nombre visible se guardaron correctamente.", href: "/app/account" });
    return c.json({ ok: true, user: result.rows[0] });
  }
  state.db.update(users).set({ displayName: parsed.data.displayName, updatedAt: now }).where(eq(users.id, user.id)).run();
  state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: user.id, action: "user.profile_updated", targetType: "user",
    targetId: user.id, metaJson: JSON.stringify({ fields: ["displayName"] }), createdAt: now,
  }).run();
  await createUserNotification(user.id, { kind: "account", title: "Perfil actualizado", message: "Los cambios de tu nombre visible se guardaron correctamente.", href: "/app/account" });
  return c.json({ ok: true, user: { id: user.id, email: user.email, displayName: parsed.data.displayName } });
});
