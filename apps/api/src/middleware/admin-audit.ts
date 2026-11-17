import { randomUUID } from "node:crypto";
import { createMiddleware } from "hono/factory";
import { auditLog } from "@axyron/db";
import type { Authed } from "./auth.ts";
import { isPg, pg } from "../lib/db.ts";
import { state } from "../lib/state.ts";

/**
 * Write a durable audit marker before every authenticated administrative API
 * operation, then append its outcome. Request bodies and credentials are never
 * copied into audit metadata.
 */
export const auditAdminAccess = createMiddleware<Authed>(async (c, next) => {
  const actor = c.get("user").id;
  const method = c.req.method.toUpperCase();
  const path = c.req.path.slice(0, 300);
  const requestId = (c.req.header("x-request-id") || "").slice(0, 128) || null;
  const eventId = randomUUID();
  const startedAt = new Date();
  const startedMeta = JSON.stringify({ method, path, requestId, state: "started" });

  try {
    if (isPg()) {
      await pg().query(
        `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
         VALUES($1,$2,'admin.request_started','route',$3,$4::jsonb,$5)`,
        [eventId, actor, path, startedMeta, startedAt],
      );
    } else {
      state.db.insert(auditLog).values({
        id: eventId, actorUserId: actor, action: "admin.request_started",
        targetType: "route", targetId: path, metaJson: startedMeta, createdAt: startedAt,
      }).run();
    }
  } catch {
    // Fail closed: do not execute privileged operations if the audit trail
    // cannot record the attempt.
    const rid = c.res.headers.get("x-request-id") || requestId || undefined;
    return c.json({ ok: false, error: "admin_audit_unavailable", ...(rid ? { requestId: rid } : {}) }, 503);
  }

  let outcome = "completed";
  try {
    await next();
    if (c.res.status >= 400) outcome = "rejected";
  } catch (error) {
    outcome = "error";
    throw error;
  } finally {
    const completedAt = new Date();
    const completedMeta = JSON.stringify({ method, path, requestId, state: outcome, status: c.res.status });
    try {
      if (isPg()) {
        await pg().query(
          `INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at)
           VALUES($1,$2,'admin.request_completed','route',$3,$4::jsonb,$5)`,
          [randomUUID(), actor, path, completedMeta, completedAt],
        );
      } else {
        state.db.insert(auditLog).values({
          id: randomUUID(), actorUserId: actor, action: "admin.request_completed",
          targetType: "route", targetId: path, metaJson: completedMeta, createdAt: completedAt,
        }).run();
      }
    } catch {
      // The durable started marker remains as evidence that the operation began.
    }
  }
});
