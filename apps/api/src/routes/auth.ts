import { Hono } from "hono";
import { z } from "zod/v3";
import { and, desc, eq, gt, gte, isNull, lt } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { auditLog, authTokens, loginAttempts, sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashPassword, hashPasswordAsync, hashToken, makeToken, verifyPasswordAsync } from "../lib/auth.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";
import { trustedClientAddress } from "../middleware/rate-limit.ts";
import { sendAuthEmail } from "../lib/email.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { jsonErrorResponse, readJsonBodySafe } from "../lib/safe-json.ts";
import { isProductionEnvironment } from "../lib/env.ts";

export const auth = new Hono<Authed>();
const emailSchema = z.string().trim().toLowerCase().email().max(320);
const passwordSchema = z.string().min(8).max(200);
// Equalize password-hash work for unknown accounts to reduce login enumeration timing.
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(32).toString("hex"));
export function shouldExposeDevAuthTokens(env: Record<string, string | undefined> = process.env) {
  if (isProductionEnvironment(env)) return false;
  return (env.APP_ENV === "development" || env.APP_ENV === "test") && env.EXPOSE_DEV_AUTH_TOKENS === "true";
}

// Email delivery latency must not reveal whether an account exists. Callers on the
// public request endpoints queue delivery instead of awaiting it.
function queueAuthEmail(input: Parameters<typeof sendAuthEmail>[0]) {
  void sendAuthEmail(input).catch((error) => {
    console.error(JSON.stringify({ level: "error", event: "auth.email_send_failed", kind: input.kind, error: error instanceof Error ? error.name : "unknown" }));
  });
}

const LOGIN_ATTEMPT_RETENTION_MS = 7 * 24 * 60 * 60_000;
const LOGIN_ATTEMPT_PURGE_INTERVAL_MS = 60 * 60_000;
// ponytail: opportunistic hourly purge from the login path; move to a scheduler if
// login traffic ever stops or the table needs a hard retention SLA.
let lastLoginAttemptPurgeMs = 0;
export function resetLoginAttemptPurgeClockForTests() { lastLoginAttemptPurgeMs = 0; }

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
  const parsed = z.object({ email: emailSchema, password: passwordSchema, acceptTerms: z.literal(true) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const email = parsed.data.email; const now = new Date(); const id = randomUUID();
  const exposeDevTokens = shouldExposeDevAuthTokens();
  if (isPg()) {
    const ex = await pg().query(`SELECT id FROM users WHERE email=$1 LIMIT 1`, [email]);
    if (ex.rowCount) return c.json({ ok: false, error: "email_exists", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
    const token = makeToken();
    const passwordHash = await hashPasswordAsync(parsed.data.password);
    try {
      await tx(async (cx) => {
        await cx.query(`INSERT INTO users(id,email,password_hash,role,status,terms_accepted_at,created_at,updated_at) VALUES($1,$2,$3,'user','active',$4,$4,$4)`, [id, email, passwordHash, now]);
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
    const delivery = await sendAuthEmail({ to: email, token, kind: "email_verify" });
    return c.json({ ok: true, user: { id, email }, emailVerification: { required: true, delivery, ...(exposeDevTokens ? { devToken: token } : {}) }, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
  }
  if (state.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get()) return c.json({ ok: false, error: "email_exists", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 409);
  const token = makeToken();
  const passwordHash = await hashPasswordAsync(parsed.data.password);
  state.sqlite.transaction(() => {
    state.db.insert(users).values({ id, email, passwordHash, role: "user", status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
    state.db.insert(authTokens).values({ id: randomUUID(), userId: id, kind: "email_verify", tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + 24 * 3600_000), createdAt: now }).run();
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: id, action: "user.registered", targetType: "user", targetId: id, metaJson: JSON.stringify({ emailVerificationPending: true }), createdAt: now }).run();
  }).immediate();
  const delivery = await sendAuthEmail({ to: email, token, kind: "email_verify" });
  return c.json({ ok: true, user: { id, email }, emailVerification: { required: true, delivery, ...(exposeDevTokens ? { devToken: token } : {}) }, ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 201);
});


auth.post("/email-verification/request", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const parsed = z.object({ email: emailSchema }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
  const exposeDevTokens = shouldExposeDevAuthTokens();
  if (isPg()) {
    const user = (await pg().query(`SELECT id,email,email_verified_at FROM users WHERE email=$1 LIMIT 1`, [parsed.data.email])).rows[0];
    if (user && !user.email_verified_at) {
      const token = await createAuthTokenPg(user.id, "email_verify", 24 * 60 * 60_000);
      queueAuthEmail({ to: user.email, token, kind: "email_verify" });
      return c.json({ ok: true, ...(exposeDevTokens ? { devToken: token } : {}) });
    }
    hashToken(makeToken()); // equalize token work for unknown/already-verified accounts
    return c.json({ ok: true });
  }
  const user = state.db.select().from(users).where(eq(users.email, parsed.data.email)).get();
  if (user && !user.emailVerifiedAt) {
    const token = createAuthTokenSqlite(user.id, "email_verify", 24 * 60 * 60_000);
    queueAuthEmail({ to: user.email, token, kind: "email_verify" });
    return c.json({ ok: true, ...(exposeDevTokens ? { devToken: token } : {}) });
  }
  hashToken(makeToken());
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
      if (!rec) return false;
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
    if (Number((consumed as any)?.changes ?? 0) !== 1) return false;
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
  const exposeDevTokens = shouldExposeDevAuthTokens();
  if (isPg()) {
    const u = await pg().query(`SELECT id FROM users WHERE email=$1 LIMIT 1`, [parsed.data.email]);
    if (!u.rowCount) {
      hashToken(makeToken()); // equalize token work for unknown accounts
      return c.json(response);
    }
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
    queueAuthEmail({ to: parsed.data.email, token, kind: "password_reset" });
    return c.json({ ...response, ...(exposeDevTokens ? { devToken: token } : {}) });
  }
  const user = state.db.select().from(users).where(eq(users.email, parsed.data.email)).get();
  if (!user) {
    hashToken(makeToken());
    return c.json(response);
  }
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
  queueAuthEmail({ to: parsed.data.email, token, kind: "password_reset" });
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
    return c.json({ ok: true });
  }
  const reset = state.sqlite.transaction(() => {
    const now = new Date();
    const rec = state.db.select().from(authTokens).where(and(eq(authTokens.tokenHash, hashToken(parsed.data.token)), eq(authTokens.kind, "password_reset"), gt(authTokens.expiresAt, now), isNull(authTokens.usedAt))).get();
    if (!rec) return false;
    const consumed = state.db.update(authTokens).set({ usedAt: now }).where(and(eq(authTokens.id, rec.id), isNull(authTokens.usedAt))).run();
    if (Number((consumed as any)?.changes ?? 0) !== 1) return false;
    const updated = state.db.update(users).set({ passwordHash, updatedAt: now }).where(eq(users.id, rec.userId)).run();
    if (Number((updated as any)?.changes ?? 0) !== 1) throw new Error("auth_token_user_missing");
    state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, rec.userId), isNull(sessions.revokedAt))).run();
    state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: rec.userId, action: "user.password_reset_completed", targetType: "user", targetId: rec.userId, createdAt: now }).run();
    return true;
  }).immediate();
  if (!reset) return c.json({ ok: false, error: "invalid_or_expired", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400);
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
  const shouldPurgeAttempts = now.getTime() - lastLoginAttemptPurgeMs >= LOGIN_ATTEMPT_PURGE_INTERVAL_MS;
  const purgeBefore = new Date(now.getTime() - LOGIN_ATTEMPT_RETENTION_MS);
  const outcome = isPg()
    ? await tx(async (cx) => {
        await cx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`login:${email}:${ip}`]);
        if (shouldPurgeAttempts) await cx.query("DELETE FROM login_attempts WHERE created_at < $1", [purgeBefore]);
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
        await cx.query(
          "INSERT INTO sessions(id,user_id,token_hash,expires_at,created_at) VALUES($1,$2,$3,$4,$5)",
          [sessionId, user.id, hashToken(token), new Date(now.getTime() + 7 * 86400_000), now],
        );
        return { rateLimited: false };
      })
    : state.sqlite.transaction(() => {
        if (shouldPurgeAttempts) state.db.delete(loginAttempts).where(lt(loginAttempts.createdAt, purgeBefore)).run();
        const fails = state.db.select({ id: loginAttempts.id }).from(loginAttempts)
          .where(and(eq(loginAttempts.email, email), eq(loginAttempts.ip, ip), eq(loginAttempts.ok, false), gte(loginAttempts.createdAt, since)))
          .limit(10).all();
        if (fails.length >= 10) return { rateLimited: true };
        state.db.insert(loginAttempts).values({
          id: randomUUID(), email, ip, ok: authenticated, createdAt: now,
        }).run();
        if (!authenticated || !token || !sessionId) return { rateLimited: false };
        state.db.insert(sessions).values({
          id: sessionId, userId: user.id, tokenHash: hashToken(token),
          expiresAt: new Date(now.getTime() + 7 * 86400_000), createdAt: now,
        }).run();
        return { rateLimited: false };
      }).immediate();

  if (shouldPurgeAttempts) lastLoginAttemptPurgeMs = now.getTime();
  if (outcome.rateLimited) return c.json({ ok: false, error: "rate_limited", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 429);
  if (!authenticated || !token) return c.json({ ok: false, error: "invalid_credentials", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 401);
  return c.json({ ok: true, token, user: { id: user.id, email: user.email, role: user.role } });
});

auth.post("/logout", requireAuth, async (c) => {
  if (isPg()) await pg().query(`UPDATE sessions SET revoked_at=$1 WHERE id=$2`, [new Date(), c.get("sessionId")]);
  else state.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, c.get("sessionId"))).run();
  return c.json({ ok: true });
});

auth.get("/sessions", requireAuth, async (c) => {
  const user = c.get("user") as any;
  if (isPg()) {
    const result = await pg().query(
      `SELECT id, created_at, expires_at, revoked_at FROM sessions WHERE user_id=$1 ORDER BY created_at DESC, id DESC LIMIT 100`,
      [user.id],
    );
    return c.json({ ok: true, sessions: result.rows });
  }
  const rows = state.db.select({
    id: sessions.id,
    createdAt: sessions.createdAt,
    expiresAt: sessions.expiresAt,
    revokedAt: sessions.revokedAt,
  }).from(sessions).where(eq(sessions.userId, user.id)).orderBy(desc(sessions.createdAt), desc(sessions.id)).limit(100).all();
  return c.json({ ok: true, sessions: rows });
});

auth.post("/logout-all", requireAuth, async (c) => {
  const user = c.get("user") as any;
  const now = new Date();
  if (isPg()) {
    await pg().query(`UPDATE sessions SET revoked_at=$1 WHERE user_id=$2 AND revoked_at IS NULL`, [now, user.id]);
  } else {
    state.db.update(sessions).set({ revokedAt: now })
      .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt))).run();
  }
  return c.json({ ok: true });
});

auth.get("/me", requireAuth, async (c) => {
  const u = c.get("user") as any;
  return c.json({ ok: true, user: { id: u.id, email: u.email, displayName: u.displayName ?? u.display_name ?? null, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt ?? u.email_verified_at, createdAt: u.createdAt ?? u.created_at } });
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
    return c.json({ ok: true, user: result.rows[0] });
  }
  state.db.update(users).set({ displayName: parsed.data.displayName, updatedAt: now }).where(eq(users.id, user.id)).run();
  state.db.insert(auditLog).values({
    id: randomUUID(), actorUserId: user.id, action: "user.profile_updated", targetType: "user",
    targetId: user.id, metaJson: JSON.stringify({ fields: ["displayName"] }), createdAt: now,
  }).run();
  return c.json({ ok: true, user: { id: user.id, email: user.email, displayName: parsed.data.displayName } });
});
