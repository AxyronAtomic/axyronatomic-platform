import { Hono } from "hono";
import { z } from "zod";
import { and, desc, eq, gt, gte, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { auditLog, authTokens, loginAttempts, sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashPassword, hashToken, makeToken, verifyPassword } from "../lib/auth.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";

export const auth = new Hono<Authed>();
const emailSchema = z.string().trim().toLowerCase().email().max(320);
const passwordSchema = z.string().min(8).max(200);
const exposeDevTokens = process.env.APP_ENV !== "production" || process.env.EXPOSE_DEV_AUTH_TOKENS === "true";
const requireEmailVerification = process.env.REQUIRE_EMAIL_VERIFICATION === "true";

function trustedProxyEnabled() {
  return process.env.TRUST_PROXY === "true";
}

function clientIp(c: any) {
  // With TRUST_PROXY=false, ignore spoofable forwarded headers. With TRUST_PROXY=true, only accept proxy-provided headers
  // when deployment explicitly configures a trusted proxy chain; this is still environment-dependent and must be validated in deploy config.
  const raw = trustedProxyEnabled()
    ? (c.req.header("cf-connecting-ip") || c.req.header("x-real-ip") || c.req.header("x-forwarded-for")?.split(",")[0] || "")
    : "";
  const ip = String(raw || "direct").trim().slice(0, 128);
  return /^[A-Za-z0-9:._-]+$/.test(ip) ? ip : "invalid";
}

function createAuthToken(userId: string, kind: "email_verify" | "password_reset", ttlMs: number) {
  const token = makeToken();
  const now = new Date();
  state.db.insert(authTokens).values({ id: randomUUID(), userId, kind, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + ttlMs), createdAt: now }).run();
  return token;
}

function consumeAuthToken(token: string, kind: "email_verify" | "password_reset") {
  const now = new Date();
  const tokenHash = hashToken(token);
  // Atomic single-use consume: UPDATE only when still unused and unexpired.
  const res = (state.sqlite.prepare(
    `UPDATE auth_tokens SET used_at=? WHERE token_hash=? AND kind=? AND used_at IS NULL AND expires_at>?`
  ).run(now.getTime(), tokenHash, kind, now.getTime()) as any);
  if (!res?.changes) return null;
  return state.db.select().from(authTokens).where(eq(authTokens.tokenHash, tokenHash)).get() || null;
}

auth.post("/register", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: emailSchema, password: passwordSchema, acceptTerms: z.literal(true) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const email = parsed.data.email;
  const now = new Date();
  if (state.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get()) return c.json({ ok: false, error: "email_exists" }, 409);
  const id = randomUUID();
  state.db.insert(users).values({ id, email, passwordHash: hashPassword(parsed.data.password), role: "user", status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  const token = createAuthToken(id, "email_verify", 24 * 3600_000);
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: id, action: "user.registered", targetType: "user", targetId: id, metaJson: JSON.stringify({ emailVerificationPending: true }), createdAt: now }).run();
  return c.json({ ok: true, user: { id, email }, emailVerification: { required: requireEmailVerification, delivery: "pending_provider", ...(exposeDevTokens ? { devToken: token } : {}) } }, 201);
});

auth.post("/verify-email", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ token: z.string().min(10).max(512) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const rec = consumeAuthToken(parsed.data.token, "email_verify");
  if (!rec) return c.json({ ok: false, error: "invalid_or_expired" }, 400);
  const now = new Date();
  state.db.update(users).set({ emailVerifiedAt: now, updatedAt: now }).where(eq(users.id, rec.userId)).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: rec.userId, action: "user.email_verified", targetType: "user", targetId: rec.userId, createdAt: now }).run();
  return c.json({ ok: true });
});

auth.post("/password-reset/request", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: emailSchema }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const user = state.db.select().from(users).where(eq(users.email, parsed.data.email)).get();
  const response = { ok: true, delivery: "pending_provider" as const };
  if (!user) return c.json(response);
  const token = createAuthToken(user.id, "password_reset", 30 * 60_000);
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: user.id, action: "user.password_reset_requested", targetType: "user", targetId: user.id, createdAt: new Date() }).run();
  return c.json({ ...response, ...(exposeDevTokens ? { devToken: token } : {}) });
});

auth.post("/password-reset/confirm", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ token: z.string().min(10).max(512), password: passwordSchema }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const tokenHash = hashToken(parsed.data.token);
  const pwHash = hashPassword(parsed.data.password);
  const now = Date.now();
  try {
    const result = state.sqlite.transaction(() => {
      const upd = state.sqlite.prepare(`UPDATE auth_tokens SET used_at=? WHERE token_hash=? AND kind='password_reset' AND used_at IS NULL AND expires_at>?`).run(now, tokenHash, now) as any;
      if (!upd?.changes) return null;
      const rec = state.db.select().from(authTokens).where(eq(authTokens.tokenHash, tokenHash)).get();
      if (!rec) throw new Error("token_consume_inconsistent");
      state.db.update(users).set({ passwordHash: pwHash, updatedAt: new Date(now) }).where(eq(users.id, rec.userId)).run();
      state.db.update(sessions).set({ revokedAt: new Date(now) }).where(and(eq(sessions.userId, rec.userId), isNull(sessions.revokedAt))).run();
      state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: rec.userId, action: "user.password_reset_completed", targetType: "user", targetId: rec.userId, createdAt: new Date(now) }).run();
      return rec;
    }).immediate();
    if (!result) return c.json({ ok: false, error: "invalid_or_expired" }, 400);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false, error: "invalid_or_expired" }, 400);
  }
});

auth.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: emailSchema, password: z.string().min(1).max(200) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const email = parsed.data.email;
  const ip = clientIp(c);
  const now = new Date();
  const since = new Date(now.getTime() - 15 * 60_000);
  const failsByEmail = state.db.select({ id: loginAttempts.id }).from(loginAttempts).where(and(eq(loginAttempts.email, email), eq(loginAttempts.ok, false), gte(loginAttempts.createdAt, since))).all();
  const failsByIp = state.db.select({ id: loginAttempts.id }).from(loginAttempts).where(and(eq(loginAttempts.ip, ip), eq(loginAttempts.ok, false), gte(loginAttempts.createdAt, since))).all();
  if (failsByEmail.length >= 10 || failsByIp.length >= 30) return c.json({ ok: false, error: "rate_limited" }, 429);
  const user = state.db.select().from(users).where(eq(users.email, email)).get();
  const ok = !!user && verifyPassword(parsed.data.password, user.passwordHash) && user.status === "active";
  state.db.insert(loginAttempts).values({ id: randomUUID(), email, ip, ok, createdAt: now }).run();
  if (!ok || !user) return c.json({ ok: false, error: "invalid_credentials" }, 401);
  if (requireEmailVerification && !user.emailVerifiedAt) return c.json({ ok: false, error: "email_verification_required" }, 403);
  const token = makeToken();
  const sessionId = randomUUID();
  state.db.insert(sessions).values({ id: sessionId, userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + 7 * 86400_000), createdAt: now }).run();
  return c.json({ ok: true, token, user: { id: user.id, email: user.email, role: user.role } });
});

auth.post("/logout", requireAuth, async (c) => {
  state.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, c.get("sessionId"))).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "session.revoked", targetType: "session", targetId: c.get("sessionId"), createdAt: new Date() }).run();
  return c.json({ ok: true });
});

auth.get("/sessions", requireAuth, async (c) => {
  const now = new Date();
  const rows = state.db.select({ id: sessions.id, expiresAt: sessions.expiresAt, createdAt: sessions.createdAt, revokedAt: sessions.revokedAt }).from(sessions).where(and(eq(sessions.userId, c.get("user").id), gt(sessions.expiresAt, now))).orderBy(desc(sessions.createdAt)).limit(50).all();
  return c.json({ ok: true, currentSessionId: c.get("sessionId"), sessions: rows });
});

auth.post("/logout-all", requireAuth, async (c) => {
  const now = new Date();
  state.db.update(sessions).set({ revokedAt: now }).where(and(eq(sessions.userId, c.get("user").id), isNull(sessions.revokedAt))).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: c.get("user").id, action: "session.revoked_all", targetType: "user", targetId: c.get("user").id, createdAt: now }).run();
  return c.json({ ok: true });
});

auth.get("/me", requireAuth, async (c) => {
  const u = c.get("user");
  return c.json({ ok: true, user: { id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt } });
});
