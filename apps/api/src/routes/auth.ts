import { Hono } from "hono";
import { z } from "zod";
import { and, eq, gte } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { auditLog, loginAttempts, sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashPassword, hashToken, makeToken, verifyPassword } from "../lib/auth.ts";
import { requireAuth, type Authed } from "../middleware/auth.ts";

export const auth = new Hono<Authed>();
const emailVerifications = new Map<string, { userId: string; token: string; expires: number }>();
const passwordResets = new Map<string, { userId: string; token: string; expires: number }>();

auth.post("/register", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email(), password: z.string().min(8), acceptTerms: z.literal(true) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const email = parsed.data.email.toLowerCase();
  const now = new Date();
  if (state.db.select({ id: users.id }).from(users).where(eq(users.email, email)).get()) return c.json({ ok: false, error: "email_exists" }, 409);
  const id = randomUUID();
  const devToken = makeToken();
  emailVerifications.set(devToken, { userId: id, token: devToken, expires: Date.now() + 24 * 3600_000 });
  state.db.insert(users).values({ id, email, passwordHash: hashPassword(parsed.data.password), role: "user", status: "active", termsAcceptedAt: now, createdAt: now, updatedAt: now }).run();
  state.db.insert(auditLog).values({ id: randomUUID(), actorUserId: id, action: "user.registered", targetType: "user", targetId: id, metaJson: JSON.stringify({ emailVerificationPending: true }), createdAt: now }).run();
  return c.json({ ok: true, user: { id, email }, emailVerification: { required: true, delivery: "pending_provider", devToken } }, 201);
});

auth.post("/verify-email", async (c) => {
  const body = await c.req.json().catch(() => null);
  const token = z.object({ token: z.string().min(10) }).safeParse(body);
  if (!token.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const rec = emailVerifications.get(token.data.token);
  if (!rec || rec.expires < Date.now()) return c.json({ ok: false, error: "invalid_or_expired" }, 400);
  state.db.update(users).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(users.id, rec.userId)).run();
  emailVerifications.delete(token.data.token);
  return c.json({ ok: true });
});

auth.post("/password-reset/request", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email() }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const user = state.db.select().from(users).where(eq(users.email, parsed.data.email.toLowerCase())).get();
  if (user) {
    const devToken = makeToken();
    passwordResets.set(devToken, { userId: user.id, token: devToken, expires: Date.now() + 30 * 60_000 });
    return c.json({ ok: true, delivery: "pending_provider", devToken });
  }
  return c.json({ ok: true, delivery: "pending_provider" });
});

auth.post("/password-reset/confirm", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ token: z.string().min(10), password: z.string().min(8) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const rec = passwordResets.get(parsed.data.token);
  if (!rec || rec.expires < Date.now()) return c.json({ ok: false, error: "invalid_or_expired" }, 400);
  state.db.update(users).set({ passwordHash: hashPassword(parsed.data.password), updatedAt: new Date() }).where(eq(users.id, rec.userId)).run();
  passwordResets.delete(parsed.data.token);
  return c.json({ ok: true });
});

auth.post("/login", async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ email: z.string().email(), password: z.string().min(1) }).safeParse(body);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const email = parsed.data.email.toLowerCase();
  const ip = c.req.header("x-forwarded-for") || "dev";
  const now = new Date();
  const since = new Date(now.getTime() - 15 * 60_000);
  const fails = state.db.select({ id: loginAttempts.id }).from(loginAttempts).where(and(eq(loginAttempts.email, email), eq(loginAttempts.ok, false), gte(loginAttempts.createdAt, since))).all();
  if (fails.length >= 10) return c.json({ ok: false, error: "rate_limited" }, 429);
  const user = state.db.select().from(users).where(eq(users.email, email)).get();
  const ok = !!user && verifyPassword(parsed.data.password, user.passwordHash) && user.status === "active";
  state.db.insert(loginAttempts).values({ id: randomUUID(), email, ip, ok, createdAt: now }).run();
  if (!ok || !user) return c.json({ ok: false, error: "invalid_credentials" }, 401);
  const token = makeToken();
  const sessionId = randomUUID();
  state.db.insert(sessions).values({ id: sessionId, userId: user.id, tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + 7 * 86400_000), createdAt: now }).run();
  return c.json({ ok: true, token, user: { id: user.id, email: user.email, role: user.role } });
});

auth.post("/logout", requireAuth, async (c) => {
  state.db.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, c.get("sessionId"))).run();
  return c.json({ ok: true });
});

auth.get("/me", requireAuth, async (c) => {
  const u = c.get("user");
  return c.json({ ok: true, user: { id: u.id, email: u.email, role: u.role, status: u.status, emailVerifiedAt: u.emailVerifiedAt, createdAt: u.createdAt } });
});
