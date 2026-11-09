import { createMiddleware } from "hono/factory";
import { eq, and, isNull, gt } from "drizzle-orm";
import { sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashToken } from "../lib/auth.ts";

export type Authed = { Variables: { user: { id: string; email: string; role: "user" | "admin" } } };

function mode() { return state.mode as "sqlite" | "postgres"; }

export const requireAuth = createMiddleware<Authed>(async (c, next) => {
  const auth = c.req.header("authorization") || "";
  const raw = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!raw) return c.json({ ok: false, error: "unauthorized" }, 401);
  const now = new Date();
  let row: any;
  if (mode() === "postgres") {
    const r = await state.pg.query(
      `SELECT s.id, u.id AS user_id, u.email, u.role, u.status FROM sessions s JOIN users u ON u.id=s.user_id
       WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > $2 LIMIT 1`,
      [hashToken(raw), now]
    );
    row = r.rows[0];
  } else {
    const srow = state.db.select({ session: sessions, user: users }).from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hashToken(raw)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now))).get();
    row = srow ? { user_id: srow.user.id, email: srow.user.email, role: srow.user.role, status: srow.user.status } : null;
  }
  if (!row) return c.json({ ok: false, error: "unauthorized" }, 401);
  if (row.status !== "active") return c.json({ ok: false, error: "account_blocked" }, 403);
  c.set("user", { id: row.user_id, email: row.email, role: row.role });
  await next();
});

export const requireAdmin = createMiddleware<Authed>(async (c, next) => {
  await requireAuth(c, async () => {});
  if (c.res.status >= 400) return c.res;
  if (c.get("user").role !== "admin") return c.json({ ok: false, error: "forbidden" }, 403);
  await next();
});
