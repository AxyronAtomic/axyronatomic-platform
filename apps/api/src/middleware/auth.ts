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
  let sessionType = "user";
  let installationId: string | null = null;
  try {
    if (mode() === "postgres") {
      const r = await state.pg.query(
        `SELECT s.id AS session_id, s.session_type, s.core_installation_id, u.* FROM sessions s JOIN users u ON u.id=s.user_id
         WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at > $2 LIMIT 1`,
        [hashToken(raw), now]
      );
      userRow = r.rows[0];
      sessionId = userRow?.session_id || "";
      sessionType = userRow?.session_type || "user";
      installationId = userRow?.core_installation_id || null;
    } else {
      const srow = state.db.select({ session: sessions, user: users }).from(sessions)
        .innerJoin(users, eq(users.id, sessions.userId))
        .where(and(eq(sessions.tokenHash, hashToken(raw)), isNull(sessions.revokedAt), gt(sessions.expiresAt, now))).get();
      userRow = srow?.user;
      sessionId = srow?.session?.id || "";
      sessionType = srow?.session?.sessionType || "user";
      installationId = srow?.session?.coreInstallationId || null;
    }
  } catch {
    // Authentication storage failures must fail closed without leaking driver
    // details or escaping as an unhandled middleware exception.
    return c.json({ ok: false, error: "authentication_store_unavailable", ...(rid ? { requestId: rid } : {}) }, 503);
  }
  if (!userRow || !sessionId) return c.json({ ok: false, error: "unauthorized", ...(rid ? { requestId: rid } : {}) }, 401);
  if (userRow.status !== "active") return c.json({ ok: false, error: "account_blocked", ...(rid ? { requestId: rid } : {}) }, 403);
  if (sessionType === "core_service") {
    const path = c.req.path;
    const isSession = c.req.method === "GET" && path === "/api/core/session";
    const isCoreRevoke = c.req.method === "POST" && path === "/api/core/oauth/revoke";
    const isModelCatalog = c.req.method === "GET" && path === "/api/chat/models";
    const coreLicense = c.req.method === "GET" && path === "/api/core/license";
    const leaseStatus = c.req.method === "GET" && /^\/api\/core\/installations\/[0-9a-f-]{36}\/lease\/status$/i.test(path);
    const leaseIssue = c.req.method === "POST" && /^\/api\/core\/installations\/[0-9a-f-]{36}\/lease$/i.test(path);
    const capabilities = c.req.method === "GET" && /^\/api\/core\/capabilities\/installations\/[0-9a-f-]{36}$/i.test(path);
    const policy = c.req.method === "GET" && path === "/api/core/policy" &&
      Boolean(c.req.query("installationId")) &&
      (!installationId || c.req.query("installationId") === installationId);
    const registration = c.req.method === "POST" && path === "/api/core/installations";
    const usageRoute = c.req.method === "POST" &&
      (path === "/api/core/usage/reservations" || /^\/api\/core\/usage\/reservations\/[0-9a-f-]{36}\/settle$/i.test(path));
    const chatConversationCreate = c.req.method === "POST" && path === "/api/chat/conversations";
    const chatMessages = /^\/api\/chat\/conversations\/[0-9a-f-]{36}\/messages$/i.test(path) &&
      (c.req.method === "GET" || c.req.method === "POST");
    const chatSubmissionLookup = c.req.method === "GET" && /^\/api\/chat\/submissions\/[A-Za-z0-9._:-]{8,128}$/i.test(path);
    const inferenceSync = c.req.method === "POST" && /^\/api\/inference\/jobs\/[A-Za-z0-9._:-]{1,128}\/sync$/i.test(path);
    let usageBound = false;
    if (usageRoute && installationId) {
      try {
        const payload = await c.req.raw.clone().json() as { installationId?: unknown };
        usageBound = payload?.installationId === installationId;
      } catch {
        usageBound = false;
      }
    }
    const resourceId = path.match(/^\/api\/core\/installations\/([0-9a-f-]{36})\/lease(?:\/status)?$/i)?.[1]
      || path.match(/^\/api\/core\/capabilities\/installations\/([0-9a-f-]{36})$/i)?.[1]
      || (path === "/api/core/policy" ? c.req.query("installationId") : null);
    const allowedUnbound = !installationId && (
      isSession || isCoreRevoke || isModelCatalog || registration ||
      ((leaseStatus || leaseIssue || capabilities || policy) && Boolean(resourceId))
    );
    const allowedBound = Boolean(installationId) && (
      isSession || isCoreRevoke || isModelCatalog || coreLicense ||
      (leaseStatus && resourceId === installationId) ||
      (leaseIssue && resourceId === installationId) ||
      (capabilities && resourceId === installationId) ||
      policy || usageBound || chatConversationCreate || chatMessages ||
      chatSubmissionLookup || inferenceSync
    );
    if (!allowedUnbound && !allowedBound) {
      return c.json({ ok: false, error: "core_service_scope_denied", ...(rid ? { requestId: rid } : {}) }, 403);
    }
    if (installationId) {
      try {
        const active = mode() === "postgres"
          ? (await state.pg.query("SELECT 1 FROM core_installations WHERE id=$1 AND user_id=$2 AND status='active' LIMIT 1", [installationId, userRow.id])).rowCount === 1
          : Boolean(state.sqlite.prepare("SELECT 1 FROM core_installations WHERE id=? AND user_id=? AND status='active' LIMIT 1").get(installationId, userRow.id));
        if (!active) return c.json({ ok: false, error: "core_installation_inactive", ...(rid ? { requestId: rid } : {}) }, 403);
      } catch {
        return c.json({ ok: false, error: "authentication_store_unavailable", ...(rid ? { requestId: rid } : {}) }, 503);
      }
    }
  }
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
