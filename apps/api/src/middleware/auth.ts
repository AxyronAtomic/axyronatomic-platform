import type { Context, Next } from "hono";
import { and, eq, gt, isNull } from "drizzle-orm";
import { sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashToken } from "../lib/auth.ts";

export type Authed = { Variables: { user: typeof users.$inferSelect; sessionId: string } };

export async function requireAuth(c: Context<Authed>, next: Next) {
  const hdr = c.req.header("authorization") || "";
  const token = hdr.startsWith("Bearer ") ? hdr.slice(7) : "";
  if (!token) return c.json({ ok: false, error: "unauthorized" }, 401);
  const now = new Date();
  const row = state.db.select({ session: sessions, user: users }).from(sessions).innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, now), isNull(sessions.revokedAt))).get();
  if (!row) return c.json({ ok: false, error: "unauthorized" }, 401);
  if (row.user.status !== "active") return c.json({ ok: false, error: "account_inactive" }, 403);
  c.set("user", row.user);
  c.set("sessionId", row.session.id);
  await next();
}

export async function requireAdmin(c: Context<Authed>, next: Next) {
  const user = c.get("user");
  if (!user || user.role !== "admin") return c.json({ ok: false, error: "forbidden" }, 403);
  await next();
}
