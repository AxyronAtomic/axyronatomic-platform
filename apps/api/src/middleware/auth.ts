import { createMiddleware } from "hono/factory";
import { eq, and, isNull, gt } from "drizzle-orm";
import { sessions, users } from "@axyron/db";
import { state } from "../lib/state.ts";
import { hashToken } from "../lib/auth.ts";

export type Authed = { Variables: { user: typeof users.$inferSelect; sessionId: string } };
export type Permission =
  | "admin:read"
  | "admin:write"
  | "billing:manage"
  | "users:manage"
  | "credits:adjust"
  | "inference:recover"
  | "audit:read";

const ROLE_PERMISSIONS: Record<string, readonly Permission[]> = {
  user: [],
  admin: ["admin:read", "admin:write", "billing:manage", "users:manage", "credits:adjust", "inference:recover", "audit:read"],
};

/** Unknown roles and permissions are denied by default. */
export function hasPermission(role: string, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.includes(permission) ?? false;
}

function mode() { return state.mode as "sqlite" | "postgres"; }

export const requireAuth = createMiddleware<Authed>(async (c, next) => {
  const auth = c.req.header("authorization") || "";
  const raw = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const rid = c.res.headers.get("x-request-id") || undefined;
  if (!raw) return c.json({ ok: false, error: "unauthorized", ...(rid ? { requestId: rid } : {}) }, 401);
  const now = new Date();
  let userRow: any;
  let sessionId = "";
  try {
    if (mode() === "postgres") {
      const r = await state.pg.query(
        `SELECT s.id AS session_id, u.* FROM sessions s JOIN users u ON u.id=s.user_id
         WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > $2 LIMIT 1`,
        [hashToken(raw), now]
      );
      userRow = r.rows[0];
      sessionId = userRow?.session_id || "";
    } else {
      const srow = state.db.select({ session: sessions, user: users }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, hashToken(raw)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now))).get();
      userRow = srow?.user;
      sessionId = srow?.session?.id || "";
    }
  } catch {
    // Authentication storage failures must fail closed without leaking driver
    // details or escaping as an unhandled middleware exception.
    return c.json({ ok: false, error: "authentication_store_unavailable", ...(rid ? { requestId: rid } : {}) }, 503);
  }
  if (!userRow || !sessionId) return c.json({ ok: false, error: "unauthorized", ...(rid ? { requestId: rid } : {}) }, 401);
  if (userRow.status !== "active") return c.json({ ok: false, error: "account_blocked", ...(rid ? { requestId: rid } : {}) }, 403);
  c.set("user", userRow);
  c.set("sessionId", sessionId);
  await next();
});

/** Must be mounted after requireAuth so the authenticated principal is available. */
export function requirePermission(permission: Permission) {
  return createMiddleware<Authed>(async (c, next) => {
    const user = c.get("user");
    if (!user || !hasPermission(String(user.role), permission)) {
      const rid = c.res.headers.get("x-request-id") || undefined;
      return c.json({ ok: false, error: "forbidden", requiredPermission: permission, ...(rid ? { requestId: rid } : {}) }, 403);
    }
    await next();
  });
}

export const requireAdmin = requirePermission("admin:read");
