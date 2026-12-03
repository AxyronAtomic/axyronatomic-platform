import { Hono } from "hono";
import { z } from "zod/v3";
import { randomUUID } from "node:crypto";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth, requirePermission } from "../middleware/auth.ts";
import { auditAdminAccess } from "../middleware/admin-audit.ts";
import { isPg, pg, tx } from "../lib/db.ts";
import { state } from "../lib/state.ts";
import { createNotificationOnce, persistNotificationRecord } from "../lib/notifications.ts";
import { readJsonBodySafe, jsonErrorResponse } from "../lib/safe-json.ts";

export const support = new Hono<Authed>();
support.use("*", requireAuth);

export const adminSupport = new Hono<Authed>();
adminSupport.use("*", requireAuth, requireAdmin, auditAdminAccess);

const ticketStatus = z.enum(["open", "pending", "resolved"]);
const priority = z.enum(["low", "normal", "high", "urgent"]);

function ticketDto(row: any) {
  return {
    id: row.id, userId: row.userId ?? row.user_id, email: row.email ?? null,
    subject: row.subject, priority: row.priority, status: row.status,
    category: row.category ?? (row.refundStatus ? "refund_request" : "general"),
    refundStatus: row.refundStatus ?? row.refund_status ?? null,
    refundInvoiceId: row.refundInvoiceId ?? row.refund_invoice_id ?? null,
    createdAt: row.createdAt ?? row.created_at, updatedAt: row.updatedAt ?? row.updated_at,
  };
}
function messageDto(row: any) {
  return {
    id: row.id, ticketId: row.ticketId ?? row.ticket_id,
    userId: row.userId ?? row.user_id, authorEmail: row.authorEmail ?? row.author_email ?? null,
    body: row.body, isInternal: row.isInternal === true || row.is_internal === true || row.isInternal === 1 || row.is_internal === 1, createdAt: row.createdAt ?? row.created_at,
  };
}

function parseJsonObject(value: unknown): Record<string, any> {
  if (value && typeof value === "object") return value as Record<string, any>;
  if (typeof value === "string" && value) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch { return {}; }
  }
  return {};
}

/** Retry transient notification-store failures without duplicating persisted events. */
async function persistAdminNotificationWithRetry(input: {
  id: string;
  userId: string;
  kind: string;
  title: string;
  message: string;
  href: string;
}) {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await createNotificationOnce(input);
      return;
    } catch (error) {
      lastError = error;
      if (attempt < 2) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (2 ** attempt)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("notification_persistence_failed");
}

function persistSqliteActiveAdminNotifications(event: {
  eventId: string;
  kind: string;
  title: string;
  message: string;
  createdAt: number;
}) {
  const admins = state.sqlite.prepare(
    "SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id ASC",
  ).all() as Array<{ id: string }>;
  for (const admin of admins) {
    persistNotificationRecord({
      id: event.eventId + ":" + String(admin.id),
      userId: String(admin.id),
      kind: event.kind,
      title: event.title,
      message: event.message,
      href: "/admin.html",
    }, event.createdAt);
  }
}

/** Notify every active administrator through the same idempotent in-app/email pipeline. */
async function notifyActiveAdmins(event: {
  eventId: string;
  kind: string;
  title: string;
  message: string;
}) {
  try {
    const admins = isPg()
      ? (await pg().query("SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id ASC")).rows
      : state.sqlite.prepare("SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id ASC").all() as Array<{ id: string }>;
    // Settle each administrator independently: one database failure must not
    // hide the outcome of the remaining deliveries.
    const results = await Promise.allSettled(admins.map((admin: any) => persistAdminNotificationWithRetry({
      id: event.eventId + ":" + String(admin.id),
      userId: String(admin.id),
      kind: event.kind,
      title: event.title,
      message: event.message,
      href: "/admin.html",
    })));
    const failedCount = results.filter((result) => result.status === "rejected").length;
    if (failedCount > 0) {
      console.error("[support] administrator notification persistence incomplete", {
        kind: event.kind,
        failedCount,
        administratorCount: admins.length,
      });
    }
  } catch (error) {
    // A notification-store outage must not turn a committed support action into an API failure.
    console.error("[support] administrator notification failed", {
      kind: event.kind,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

support.post("/tickets", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    subject: z.string().trim().min(5).max(160),
    message: z.string().trim().min(10).max(5000),
    priority: priority.default("normal"),
    refundRequest: z.object({ invoiceId: z.string().uuid(), reason: z.string().trim().min(10).max(2000) }).optional(),
  }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const userId = c.get("user").id, now = new Date(), ticketId = randomUUID(), messageId = randomUUID();
  try {
  if (isPg()) {
    await tx(async (cx) => {
      if (parsed.data.refundRequest) {
        const invoice = (await cx.query("SELECT id,status,user_id FROM invoices WHERE id=$1 FOR UPDATE", [parsed.data.refundRequest.invoiceId])).rows[0];
        if (!invoice || String(invoice.user_id) !== userId) throw new Error("refund_invoice_not_found");
        if (invoice.status !== "paid") throw new Error("refund_invoice_not_paid");
        const financialCase = (await cx.query("SELECT invoice_id FROM invoice_financial_cases WHERE invoice_id=$1 LIMIT 1", [invoice.id])).rows[0];
        if (financialCase) throw new Error("refund_request_already_open");
        const active = (await cx.query("SELECT ticket_id FROM support_refund_requests WHERE invoice_id=$1 AND status IN ('pending','approved','refund_pending_credit_review') LIMIT 1", [invoice.id])).rows[0];
        if (active) throw new Error("refund_request_already_open");
      }
      await cx.query("INSERT INTO support_tickets(id,user_id,subject,priority,status,created_at,updated_at) VALUES($1,$2,$3,$4,'open',$5,$5)", [ticketId,userId,parsed.data.subject,parsed.data.priority,now]);
      await cx.query("INSERT INTO support_messages(id,ticket_id,user_id,body,is_internal,created_at) VALUES($1,$2,$3,$4,FALSE,$5)", [messageId,ticketId,userId,parsed.data.message,now]);
      if (parsed.data.refundRequest) await cx.query("INSERT INTO support_refund_requests(ticket_id,invoice_id,user_id,status,request_reason,created_at,updated_at) VALUES($1,$2,$3,'pending',$4,$5,$5)", [ticketId,parsed.data.refundRequest.invoiceId,userId,parsed.data.refundRequest.reason,now]);
      await cx.query(
        "INSERT INTO support_notification_outbox(id,kind,title,message,href,created_at) VALUES($1,$2,$3,$4,$5,$6)",
        ["support:new:" + ticketId, "support_new_ticket", "Nuevo ticket de soporte", "Un cliente ha abierto el ticket " + ticketId + ": " + parsed.data.subject, "/admin.html", now],
      );
    });
  } else {
    state.sqlite.transaction(() => {
      if (parsed.data.refundRequest) {
        const invoice = state.sqlite.prepare("SELECT id,status,user_id FROM invoices WHERE id=?").get(parsed.data.refundRequest.invoiceId) as any;
        if (!invoice || String(invoice.user_id) !== userId) throw new Error("refund_invoice_not_found");
        if (invoice.status !== "paid") throw new Error("refund_invoice_not_paid");
        const financialCase = state.sqlite.prepare("SELECT invoice_id FROM invoice_financial_cases WHERE invoice_id=? LIMIT 1").get(invoice.id);
        if (financialCase) throw new Error("refund_request_already_open");
        const active = state.sqlite.prepare("SELECT ticket_id FROM support_refund_requests WHERE invoice_id=? AND status IN ('pending','approved','refund_pending_credit_review') LIMIT 1").get(invoice.id);
        if (active) throw new Error("refund_request_already_open");
      }
      state.sqlite.prepare("INSERT INTO support_tickets(id,user_id,subject,priority,status,created_at,updated_at) VALUES(?,?,?,?, 'open',?,?)").run(ticketId,userId,parsed.data.subject,parsed.data.priority,now.getTime(),now.getTime());
      state.sqlite.prepare("INSERT INTO support_messages(id,ticket_id,user_id,body,is_internal,created_at) VALUES(?,?,?,?,0,?)").run(messageId,ticketId,userId,parsed.data.message,now.getTime());
      if (parsed.data.refundRequest) state.sqlite.prepare("INSERT INTO support_refund_requests(ticket_id,invoice_id,user_id,status,request_reason,created_at,updated_at) VALUES(?,?,?,'pending',?,?,?)").run(ticketId,parsed.data.refundRequest.invoiceId,userId,parsed.data.refundRequest.reason,now.getTime(),now.getTime());
      persistSqliteActiveAdminNotifications({
        eventId: "support:new:" + ticketId,
        kind: "support_new_ticket",
        title: "Nuevo ticket de soporte",
        message: "Un cliente ha abierto el ticket " + ticketId + ": " + parsed.data.subject,
        createdAt: now.getTime(),
      });
    }).immediate();
  }
  } catch (error) {
    const code = String((error as Error)?.message || "");
    if (code === "refund_invoice_not_found") return c.json({ ok:false,error:code },404);
    if (code === "refund_invoice_not_paid") return c.json({ ok:false,error:code },409);
    if (code === "refund_request_already_open") return c.json({ ok:false,error:code },409);
    throw error;
  }
  if (!isPg()) {
    await notifyActiveAdmins({
      eventId: "support:new:" + ticketId,
      kind: "support_new_ticket",
      title: "Nuevo ticket de soporte",
      message: "Un cliente ha abierto el ticket " + ticketId + ": " + parsed.data.subject,
    });
  }
  return c.json({ ok: true, ticket: { id: ticketId, subject: parsed.data.subject, priority: parsed.data.priority, status: "open", category: parsed.data.refundRequest ? "refund_request" : "general", refundStatus: parsed.data.refundRequest ? "pending" : null, refundInvoiceId: parsed.data.refundRequest?.invoiceId ?? null, createdAt: now } }, 201);
});

support.get("/tickets", async (c) => {
  const userId = c.get("user").id;
  const rows = isPg()
    ? (await pg().query("SELECT t.id,t.user_id AS \"userId\",t.subject,t.priority,t.status,t.created_at AS \"createdAt\",t.updated_at AS \"updatedAt\",r.status AS \"refundStatus\",r.invoice_id AS \"refundInvoiceId\" FROM support_tickets t LEFT JOIN support_refund_requests r ON r.ticket_id=t.id WHERE t.user_id=$1 ORDER BY t.updated_at DESC LIMIT 100", [userId])).rows
    : state.sqlite.prepare("SELECT t.id,t.user_id AS userId,t.subject,t.priority,t.status,t.created_at AS createdAt,t.updated_at AS updatedAt,r.status AS refundStatus,r.invoice_id AS refundInvoiceId FROM support_tickets t LEFT JOIN support_refund_requests r ON r.ticket_id=t.id WHERE t.user_id=? ORDER BY t.updated_at DESC LIMIT 100").all(userId);
  return c.json({ ok: true, tickets: rows.map(ticketDto) });
});

support.get("/tickets/:id", async (c) => {
  const userId = c.get("user").id, id = c.req.param("id");
  const ticket = isPg()
    ? (await pg().query("SELECT id,user_id AS \"userId\",subject,priority,status,created_at AS \"createdAt\",updated_at AS \"updatedAt\" FROM support_tickets WHERE id=$1 AND user_id=$2 LIMIT 1", [id,userId])).rows[0]
    : state.sqlite.prepare("SELECT id,user_id AS userId,subject,priority,status,created_at AS createdAt,updated_at AS updatedAt FROM support_tickets WHERE id=? AND user_id=? LIMIT 1").get(id,userId);
  if (!ticket) return c.json({ ok: false, error: "ticket_not_found" }, 404);
  const refundRequest = isPg()
    ? (await pg().query("SELECT invoice_id AS \"invoiceId\",status,request_reason AS \"requestReason\",decision_reason AS \"decisionReason\",decided_at AS \"decidedAt\" FROM support_refund_requests WHERE ticket_id=$1", [id])).rows[0] ?? null
    : state.sqlite.prepare("SELECT invoice_id AS invoiceId,status,request_reason AS requestReason,decision_reason AS decisionReason,decided_at AS decidedAt FROM support_refund_requests WHERE ticket_id=?").get(id) ?? null;
  const messages = isPg()
    ? (await pg().query("SELECT m.id,m.ticket_id AS \"ticketId\",m.user_id AS \"userId\",u.email AS \"authorEmail\",m.body,m.created_at AS \"createdAt\" FROM support_messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.ticket_id=$1 AND m.is_internal=FALSE ORDER BY m.created_at ASC", [id])).rows
    : state.sqlite.prepare("SELECT m.id,m.ticket_id AS ticketId,m.user_id AS userId,u.email AS authorEmail,m.body,m.created_at AS createdAt FROM support_messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.ticket_id=? AND m.is_internal=0 ORDER BY m.created_at ASC").all(id);
  return c.json({ ok: true, ticket: { ...ticketDto(ticket), refundRequest }, messages: messages.map(messageDto) });
});

support.post("/tickets/:id/replies", async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({ message: z.string().trim().min(2).max(5000) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = c.req.param("id"), userId = c.get("user").id, now = new Date(), messageId = randomUUID();
  let found = false;
  if (isPg()) {
    await tx(async (cx) => {
      const ticket = (await cx.query("SELECT id,status FROM support_tickets WHERE id=$1 AND user_id=$2 FOR UPDATE", [id,userId])).rows[0];
      if (!ticket) return;
      found = true;
      const previousStatus = String(ticket.status);
      await cx.query("INSERT INTO support_messages(id,ticket_id,user_id,body,is_internal,created_at) VALUES($1,$2,$3,$4,FALSE,$5)", [messageId,id,userId,parsed.data.message,now]);
      await cx.query("UPDATE support_tickets SET status='open',updated_at=$1 WHERE id=$2", [now,id]);
      if (previousStatus !== "open") {
        await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'support.ticket_status_changed','support_ticket',$3,$4::jsonb,$5)", [randomUUID(),userId,id,JSON.stringify({ previousStatus, status: "open", source: "customer_reply" }),now]);
      }
      await cx.query(
        "INSERT INTO support_notification_outbox(id,kind,title,message,href,created_at) VALUES($1,$2,$3,$4,$5,$6)",
        ["support:customer-reply:" + messageId, "support_customer_reply", "Nueva respuesta de cliente", "Un cliente ha respondido al ticket " + id + ".", "/admin.html", now],
      );
    });
  } else {
    state.sqlite.transaction(() => {
      const ticket = state.sqlite.prepare("SELECT id,status FROM support_tickets WHERE id=? AND user_id=?").get(id,userId) as any;
      if (!ticket) return;
      found = true;
      const previousStatus = String(ticket.status);
      state.sqlite.prepare("INSERT INTO support_messages(id,ticket_id,user_id,body,is_internal,created_at) VALUES(?,?,?,?,0,?)").run(messageId,id,userId,parsed.data.message,now.getTime());
      state.sqlite.prepare("UPDATE support_tickets SET status='open',updated_at=? WHERE id=?").run(now.getTime(),id);
      if (previousStatus !== "open") {
        state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'support.ticket_status_changed','support_ticket',?,?,?)").run(randomUUID(),userId,id,JSON.stringify({ previousStatus, status: "open", source: "customer_reply" }),now.getTime());
      }
      persistSqliteActiveAdminNotifications({
        eventId: "support:customer-reply:" + messageId,
        kind: "support_customer_reply",
        title: "Nueva respuesta de cliente",
        message: "Un cliente ha respondido al ticket " + id + ".",
        createdAt: now.getTime(),
      });
    }).immediate();
  }
  if (!found) return c.json({ ok: false, error: "ticket_not_found" }, 404);
  if (!isPg()) {
    await notifyActiveAdmins({
      eventId: "support:customer-reply:" + messageId,
      kind: "support_customer_reply",
      title: "Nueva respuesta de cliente",
      message: "Un cliente ha respondido al ticket " + id + ".",
    });
  }
  return c.json({ ok: true, messageId }, 201);
});

adminSupport.get("/audit", requirePermission("admin:read"), async (c) => {
  const rawLimit = c.req.query("limit") ?? "10";
  const rawOffset = c.req.query("offset") ?? "0";
  const query = (c.req.query("q") ?? "").trim();
  const limit = Number(rawLimit), offset = Number(rawOffset);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
      !Number.isInteger(offset) || offset < 0 || offset > 100000 ||
      query.length > 120) {
    return c.json({ ok: false, error: "invalid_audit_query" }, 400);
  }
  if (isPg()) {
    const pattern = query ? `%${query}%` : null;
    const filter = `(a.action LIKE 'support.%' OR a.target_type IN ('support_ticket','support_notification_outbox'))`;
    const params = [pattern, limit, offset];
    const [count, rows] = await Promise.all([
      pg().query(`SELECT COUNT(*)::bigint AS total FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id WHERE ${filter} AND ($1::text IS NULL OR a.action ILIKE $1 OR COALESCE(a.target_type,'') ILIKE $1 OR COALESCE(a.target_id,'') ILIKE $1 OR COALESCE(actor.email,'') ILIKE $1)`, [pattern]),
      pg().query(`SELECT a.id,a.action,a.target_type,a.target_id,a.meta_json,a.created_at AS "createdAt",a.actor_user_id AS "actorUserId",actor.email AS "actorEmail" FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id WHERE ${filter} AND ($1::text IS NULL OR a.action ILIKE $1 OR COALESCE(a.target_type,'') ILIKE $1 OR COALESCE(a.target_id,'') ILIKE $1 OR COALESCE(actor.email,'') ILIKE $1) ORDER BY a.created_at DESC,a.id DESC LIMIT $2 OFFSET $3`, params),
    ]);
    return c.json({ ok: true, items: rows.rows, total: Number(count.rows[0]?.total || 0), limit, offset });
  }
  const pattern = query ? `%${query}%` : null;
  const filter = `(a.action LIKE 'support.%' OR a.target_type IN ('support_ticket','support_notification_outbox'))`;
  const total = state.sqlite.prepare(`SELECT COUNT(*) AS total FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id WHERE ${filter} AND (? IS NULL OR a.action LIKE ? ESCAPE '\\' OR COALESCE(a.target_type,'') LIKE ? ESCAPE '\\' OR COALESCE(a.target_id,'') LIKE ? ESCAPE '\\' OR COALESCE(actor.email,'') LIKE ? ESCAPE '\\')`).get(pattern, pattern, pattern, pattern, pattern) as { total: number };
  const rows = state.sqlite.prepare(`SELECT a.id,a.action,a.target_type,a.target_id,a.meta_json,a.created_at AS createdAt,a.actor_user_id AS actorUserId,actor.email AS actorEmail FROM audit_log a LEFT JOIN users actor ON actor.id=a.actor_user_id WHERE ${filter} AND (? IS NULL OR a.action LIKE ? ESCAPE '\\' OR COALESCE(a.target_type,'') LIKE ? ESCAPE '\\' OR COALESCE(a.target_id,'') LIKE ? ESCAPE '\\' OR COALESCE(actor.email,'') LIKE ? ESCAPE '\\') ORDER BY a.created_at DESC,a.id DESC LIMIT ? OFFSET ?`).all(pattern, pattern, pattern, pattern, pattern, limit, offset);
  return c.json({ ok: true, items: rows, total: Number(total?.total || 0), limit, offset });
});

adminSupport.get("/notification-outbox", requirePermission("admin:read"), async (c) => {
  if (!isPg()) return c.json({ ok: false, error: "notification_outbox_requires_postgres" }, 503);
  const statusSchema = z.enum(["pending", "processing", "delivered", "dead_letter"]);
  const rawStatus = c.req.query("status");
  const parsedStatus = rawStatus ? statusSchema.safeParse(rawStatus) : null;
  if (parsedStatus && !parsedStatus.success) return c.json({ ok: false, error: "invalid_status" }, 400);
  const rawLimit = Number(c.req.query("limit") || 50);
  const rawOffset = Number(c.req.query("offset") || 0);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 100 ||
      !Number.isInteger(rawOffset) || rawOffset < 0 || rawOffset > 10000) {
    return c.json({ ok: false, error: "invalid_pagination" }, 400);
  }
  const [summaryResult, eventsResult] = await Promise.all([
    pg().query("SELECT status,COUNT(*)::bigint AS count FROM support_notification_outbox GROUP BY status"),
    pg().query(
      `SELECT id,kind,audience,status,attempts,available_at AS "availableAt",
              created_at AS "createdAt",processed_at AS "processedAt"
       FROM support_notification_outbox
       WHERE ($1::text IS NULL OR status=$1)
       ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`,
      [parsedStatus?.data ?? null, rawLimit, rawOffset],
    ),
  ]);
  const counts = { pending: 0, processing: 0, delivered: 0, dead_letter: 0 };
  for (const row of summaryResult.rows) {
    if (row.status in counts) counts[row.status as keyof typeof counts] = Number(row.count);
  }
  return c.json({
    ok: true,
    readOnly: true,
    summary: counts,
    filter: parsedStatus?.data ?? null,
    limit: rawLimit,
    offset: rawOffset,
    events: eventsResult.rows,
  });
});

adminSupport.post("/notification-outbox/:id/retry", requirePermission("admin:write"), async (c) => {
  if (!isPg()) return c.json({ ok: false, error: "notification_outbox_requires_postgres" }, 503);
  const id = c.req.param("id");
  const actor = c.get("user").id;
  const result = await tx(async (cx) => {
    const updated = await cx.query(
      `UPDATE support_notification_outbox
       SET status='pending',attempts=0,available_at=now(),lease_owner=NULL,
           lease_expires_at=NULL,processed_at=NULL,last_error=NULL
       WHERE id=$1 AND status='dead_letter'
       RETURNING id,kind,audience,status,attempts,available_at AS "availableAt"`,
      [id],
    );
    const event = updated.rows[0];
    if (!event) return null;
    await cx.query(
      "INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'support.notification_retried','support_notification_outbox',$3,$4::jsonb,now())",
      [randomUUID(),actor,id,JSON.stringify({ kind: event.kind, audience: event.audience })],
    );
    return event;
  });
  if (!result) return c.json({ ok: false, error: "dead_letter_event_not_found" }, 404);
  return c.json({ ok: true, event: result });
});

adminSupport.get("/tickets", requirePermission("admin:read"), async (c) => {
  const rawLimit = Number(c.req.query("limit") || 100);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 200) return c.json({ ok: false, error: "invalid_limit" }, 400);
  const rows = isPg()
    ? (await pg().query("SELECT t.id,t.user_id AS \"userId\",u.email,t.subject,t.priority,t.status,t.created_at AS \"createdAt\",t.updated_at AS \"updatedAt\",r.status AS \"refundStatus\",r.invoice_id AS \"refundInvoiceId\" FROM support_tickets t JOIN users u ON u.id=t.user_id LEFT JOIN support_refund_requests r ON r.ticket_id=t.id ORDER BY t.updated_at DESC LIMIT $1", [rawLimit])).rows
    : state.sqlite.prepare("SELECT t.id,t.user_id AS userId,u.email,t.subject,t.priority,t.status,t.created_at AS createdAt,t.updated_at AS updatedAt,r.status AS refundStatus,r.invoice_id AS refundInvoiceId FROM support_tickets t JOIN users u ON u.id=t.user_id LEFT JOIN support_refund_requests r ON r.ticket_id=t.id ORDER BY t.updated_at DESC LIMIT ?").all(rawLimit);
  return c.json({ ok: true, tickets: rows.map(ticketDto) });
});

adminSupport.get("/tickets/:id", requirePermission("admin:read"), async (c) => {
  const id = c.req.param("id");
  const ticket = isPg()
    ? (await pg().query("SELECT t.id,t.user_id AS \"userId\",u.email,t.subject,t.priority,t.status,t.created_at AS \"createdAt\",t.updated_at AS \"updatedAt\" FROM support_tickets t JOIN users u ON u.id=t.user_id WHERE t.id=$1 LIMIT 1", [id])).rows[0]
    : state.sqlite.prepare("SELECT t.id,t.user_id AS userId,u.email,t.subject,t.priority,t.status,t.created_at AS createdAt,t.updated_at AS updatedAt FROM support_tickets t JOIN users u ON u.id=t.user_id WHERE t.id=? LIMIT 1").get(id);
  if (!ticket) return c.json({ ok: false, error: "ticket_not_found" }, 404);
  const refundRequest = isPg()
    ? (await pg().query("SELECT invoice_id AS \"invoiceId\",status,request_reason AS \"requestReason\",decision_reason AS \"decisionReason\",decided_by AS \"decidedBy\",decided_at AS \"decidedAt\",external_refund_reference AS \"externalRefundReference\",refunded_at AS \"refundedAt\" FROM support_refund_requests WHERE ticket_id=$1", [id])).rows[0] ?? null
    : state.sqlite.prepare("SELECT invoice_id AS invoiceId,status,request_reason AS requestReason,decision_reason AS decisionReason,decided_by AS decidedBy,decided_at AS decidedAt,external_refund_reference AS externalRefundReference,refunded_at AS refundedAt FROM support_refund_requests WHERE ticket_id=?").get(id) ?? null;
  const messages = isPg()
    ? (await pg().query("SELECT m.id,m.ticket_id AS \"ticketId\",m.user_id AS \"userId\",u.email AS \"authorEmail\",m.body,m.is_internal AS \"isInternal\",m.created_at AS \"createdAt\" FROM support_messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.ticket_id=$1 ORDER BY m.created_at ASC", [id])).rows
    : state.sqlite.prepare("SELECT m.id,m.ticket_id AS ticketId,m.user_id AS userId,u.email AS authorEmail,m.body,m.is_internal AS isInternal,m.created_at AS createdAt FROM support_messages m LEFT JOIN users u ON u.id=m.user_id WHERE m.ticket_id=? ORDER BY m.created_at ASC").all(id);
  return c.json({ ok: true, ticket: { ...ticketDto(ticket), refundRequest }, messages: messages.map(messageDto) });
});

adminSupport.post("/tickets/:id/refund-decision", requirePermission("billing:manage"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({
    decision: z.enum(["approved", "rejected"]),
    reason: z.string().trim().min(5).max(1000),
  }).strict().safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const ticketId = c.req.param("id"), actor = c.get("user").id, now = new Date();
  let ownerId = "", invoiceId = "", changed = false;
  try {
    if (isPg()) {
      await tx(async (cx) => {
        const ticket = (await cx.query("SELECT id,user_id FROM support_tickets WHERE id=$1 FOR UPDATE", [ticketId])).rows[0];
        if (!ticket) throw new Error("ticket_not_found");
        ownerId = String(ticket.user_id);
        const request = (await cx.query("SELECT status,invoice_id FROM support_refund_requests WHERE ticket_id=$1 FOR UPDATE", [ticketId])).rows[0];
        if (!request) throw new Error("refund_request_not_found");
        if (request.status !== "pending") throw new Error("refund_request_already_decided");
        invoiceId = String(request.invoice_id);
        const invoice = (await cx.query("SELECT id,user_id,status,meta_json FROM invoices WHERE id=$1 FOR UPDATE", [invoiceId])).rows[0];
        if (!invoice || String(invoice.user_id) !== ownerId) throw new Error("refund_invoice_not_found");
        if (parsed.data.decision === "approved") {
          if (invoice.status !== "paid") throw new Error("refund_invoice_not_paid");
          const financialCase = (await cx.query("SELECT invoice_id FROM invoice_financial_cases WHERE invoice_id=$1 LIMIT 1", [invoiceId])).rows[0];
          if (financialCase) throw new Error("invoice_refund_already_recorded");
          const invoiceMeta = parseJsonObject(invoice.meta_json);
          if (invoiceMeta.refund && typeof invoiceMeta.refund === "object") throw new Error("invoice_refund_already_recorded");
        }
        await cx.query("UPDATE support_refund_requests SET status=$1,decision_reason=$2,decided_by=$3,decided_at=$4,updated_at=$4 WHERE ticket_id=$5 AND status='pending'",
          [parsed.data.decision,parsed.data.reason,actor,now,ticketId]);
        await cx.query("UPDATE support_tickets SET status=$1,updated_at=$2 WHERE id=$3",
          [parsed.data.decision === "rejected" ? "resolved" : "pending",now,ticketId]);
        await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,$3,'support_ticket',$4,$5::jsonb,$6)",
          [randomUUID(),actor,parsed.data.decision === "approved" ? "support.refund_approved" : "support.refund_rejected",ticketId,JSON.stringify({ invoiceId, reason: parsed.data.reason }),now]);
        await cx.query("INSERT INTO support_notification_outbox(id,kind,title,message,href,created_at,audience,recipient_user_id) VALUES($1,'support_refund_decision',$2,$3,'/app/support',$4,'user',$5)",
          ["support:refund-decision:"+ticketId+":"+parsed.data.decision,parsed.data.decision === "approved" ? "Solicitud de reembolso aprobada" : "Solicitud de reembolso rechazada",
           parsed.data.decision === "approved" ? "Tu solicitud fue aprobada. El reembolso aún debe ser ejecutado y registrado por el equipo." : "Tu solicitud de reembolso fue rechazada. Consulta el motivo en tu ticket.",now,ownerId]);
        changed = true;
      });
    } else {
      state.sqlite.transaction(() => {
        const ticket = state.sqlite.prepare("SELECT id,user_id AS userId FROM support_tickets WHERE id=?").get(ticketId) as any;
        if (!ticket) throw new Error("ticket_not_found");
        ownerId = String(ticket.userId);
        const request = state.sqlite.prepare("SELECT status,invoice_id AS invoiceId FROM support_refund_requests WHERE ticket_id=?").get(ticketId) as any;
        if (!request) throw new Error("refund_request_not_found");
        if (request.status !== "pending") throw new Error("refund_request_already_decided");
        invoiceId = String(request.invoiceId);
        const invoice = state.sqlite.prepare("SELECT id,user_id,status,meta_json AS metaJson FROM invoices WHERE id=?").get(invoiceId) as any;
        if (!invoice || String(invoice.user_id) !== ownerId) throw new Error("refund_invoice_not_found");
        if (parsed.data.decision === "approved") {
          if (invoice.status !== "paid") throw new Error("refund_invoice_not_paid");
          const financialCase = state.sqlite.prepare("SELECT invoice_id FROM invoice_financial_cases WHERE invoice_id=? LIMIT 1").get(invoiceId);
          if (financialCase) throw new Error("invoice_refund_already_recorded");
          const invoiceMeta = parseJsonObject(invoice.metaJson);
          if (invoiceMeta.refund && typeof invoiceMeta.refund === "object") throw new Error("invoice_refund_already_recorded");
        }
        state.sqlite.prepare("UPDATE support_refund_requests SET status=?,decision_reason=?,decided_by=?,decided_at=?,updated_at=? WHERE ticket_id=? AND status='pending'")
          .run(parsed.data.decision,parsed.data.reason,actor,now.getTime(),now.getTime(),ticketId);
        state.sqlite.prepare("UPDATE support_tickets SET status=?,updated_at=? WHERE id=?")
          .run(parsed.data.decision === "rejected" ? "resolved" : "pending",now.getTime(),ticketId);
        state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,?,?,?, ?,?)")
          .run(randomUUID(),actor,parsed.data.decision === "approved" ? "support.refund_approved" : "support.refund_rejected","support_ticket",ticketId,JSON.stringify({ invoiceId, reason: parsed.data.reason }),now.getTime());
        persistNotificationRecord({
          id:"support:refund-decision:"+ticketId+":"+parsed.data.decision,userId:ownerId,kind:"support_refund_decision",
          title:parsed.data.decision === "approved" ? "Solicitud de reembolso aprobada" : "Solicitud de reembolso rechazada",
          message:parsed.data.decision === "approved" ? "Tu solicitud fue aprobada. El reembolso aún debe ser ejecutado y registrado por el equipo." : "Tu solicitud de reembolso fue rechazada. Consulta el motivo en tu ticket.",
          href:"/app/support",
        },now.getTime());
        changed = true;
      }).immediate();
    }
  } catch (error) {
    const code = String((error as Error)?.message || "unknown_error");
    const status = code === "ticket_not_found" || code === "refund_request_not_found" || code === "refund_invoice_not_found" ? 404
      : code === "refund_request_already_decided" || code === "refund_invoice_not_paid" || code === "invoice_refund_already_recorded" ? 409 : 500;
    if (status !== 500) return c.json({ ok:false,error:code },status as any);
    throw error;
  }
  return c.json({ ok:true,changed,decision:parsed.data.decision,invoiceId });
});

adminSupport.get("/tickets/:id/audit", requirePermission("admin:read"), async (c) => {
  const id = c.req.param("id");
  if (isPg()) {
    const rows = (await pg().query(
      `SELECT a.id,a.action,a.target_type AS "targetType",a.target_id AS "targetId",
              a.meta_json AS "metaJson",a.created_at AS "createdAt",
              a.actor_user_id AS "actorUserId",actor.email AS "actorEmail"
       FROM audit_log a
       LEFT JOIN users actor ON actor.id=a.actor_user_id
       WHERE a.target_type='support_ticket' AND a.target_id=$1
       ORDER BY a.created_at ASC,a.id ASC`,
      [id],
    )).rows;
    return c.json({ ok: true, items: rows });
  }
  const rows = state.sqlite.prepare(
    `SELECT a.id,a.action,a.target_type AS targetType,a.target_id AS targetId,
            a.meta_json AS metaJson,a.created_at AS createdAt,
            a.actor_user_id AS actorUserId,actor.email AS actorEmail
     FROM audit_log a
     LEFT JOIN users actor ON actor.id=a.actor_user_id
     WHERE a.target_type='support_ticket' AND a.target_id=?
     ORDER BY a.created_at ASC,a.id ASC`,
  ).all(id);
  return c.json({ ok: true, items: rows });
});

adminSupport.post("/tickets/:id/replies", requirePermission("admin:write"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({ message: z.string().trim().min(2).max(5000) }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = c.req.param("id"), actor = c.get("user").id, now = new Date(), messageId = randomUUID();
  let ticketOwnerId = "";
  try {
    if (isPg()) await tx(async (cx) => {
      const found = (await cx.query("SELECT id,user_id,status FROM support_tickets WHERE id=$1 FOR UPDATE", [id])).rows[0];
      if (!found) throw new Error("ticket_not_found");
      ticketOwnerId = String(found.user_id);
      const previousStatus = String(found.status);
      await cx.query("INSERT INTO support_messages(id,ticket_id,user_id,body,is_internal,created_at) VALUES($1,$2,$3,$4,FALSE,$5)", [messageId,id,actor,parsed.data.message,now]);
      await cx.query("UPDATE support_tickets SET status='pending',updated_at=$1 WHERE id=$2", [now,id]);
      await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'support.ticket_replied','support_ticket',$3,$4::jsonb,$5)", [randomUUID(),actor,id,JSON.stringify({messageId}),now]);
      if (previousStatus !== "pending") {
        await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'support.ticket_status_changed','support_ticket',$3,$4::jsonb,$5)", [randomUUID(),actor,id,JSON.stringify({ previousStatus, status: "pending", source: "admin_reply" }),now]);
      }
      await cx.query(
        "INSERT INTO support_notification_outbox(id,kind,title,message,href,created_at,audience,recipient_user_id) VALUES($1,$2,$3,$4,$5,$6,'user',$7)",
        ["support:reply:" + messageId, "support_reply", "Nueva respuesta de soporte", "El equipo de AXYRON ATOMIC ha respondido a tu solicitud: " + id, "/app/support", now, ticketOwnerId],
      );
    });
    else state.sqlite.transaction(() => {
      const found = state.sqlite.prepare("SELECT id,user_id AS userId,status FROM support_tickets WHERE id=?").get(id) as any;
      if (!found) throw new Error("ticket_not_found");
      ticketOwnerId = String(found.userId);
      const previousStatus = String(found.status);
      state.sqlite.prepare("INSERT INTO support_messages(id,ticket_id,user_id,body,is_internal,created_at) VALUES(?,?,?,?,0,?)").run(messageId,id,actor,parsed.data.message,now.getTime());
      state.sqlite.prepare("UPDATE support_tickets SET status='pending',updated_at=? WHERE id=?").run(now.getTime(),id);
      state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'support.ticket_replied','support_ticket',?,?,?)").run(randomUUID(),actor,id,JSON.stringify({messageId}),now.getTime());
      if (previousStatus !== "pending") {
        state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'support.ticket_status_changed','support_ticket',?,?,?)").run(randomUUID(),actor,id,JSON.stringify({ previousStatus, status: "pending", source: "admin_reply" }),now.getTime());
      }
      persistNotificationRecord({
        id: "support:reply:" + messageId,
        userId: ticketOwnerId,
        kind: "support_reply",
        title: "Nueva respuesta de soporte",
        message: "El equipo de AXYRON ATOMIC ha respondido a tu solicitud: " + id,
        href: "/app/support",
      }, now.getTime());
    }).immediate();
  } catch (error) {
    if (String((error as Error)?.message) === "ticket_not_found") return c.json({ ok: false, error: "ticket_not_found" }, 404);
    throw error;
  }
  if (!isPg()) {
    await createNotificationOnce({
      id: "support:reply:" + messageId,
      userId: ticketOwnerId,
      kind: "support_reply",
      title: "Nueva respuesta de soporte",
      message: "El equipo de AXYRON ATOMIC ha respondido a tu solicitud: " + id,
      href: "/app/support",
    });
  }
  return c.json({ ok: true, messageId });
});

adminSupport.patch("/tickets/:id", requirePermission("admin:write"), async (c) => {
  const bodyRes = await readJsonBodySafe(c);
  if (!bodyRes.ok) return bodyRes.error === "payload_too_large" ? jsonErrorResponse(c, bodyRes.error) : c.json({ ok: false, error: "invalid_input" }, 400);
  const parsed = z.object({ status: ticketStatus }).safeParse(bodyRes.data);
  if (!parsed.success) return c.json({ ok: false, error: "invalid_input" }, 400);
  const id = c.req.param("id"), actor = c.get("user").id, now = new Date();
  let exists = false, statusChanged = false, ticketOwnerId = "";
  if (isPg()) {
    await tx(async (cx) => {
      const ticket = (await cx.query("SELECT id,user_id,status FROM support_tickets WHERE id=$1 FOR UPDATE", [id])).rows[0];
      if (!ticket) return;
      exists = true;
      ticketOwnerId = String(ticket.user_id);
      if (ticket.status === parsed.data.status) return;
      await cx.query("UPDATE support_tickets SET status=$1,updated_at=$2 WHERE id=$3", [parsed.data.status,now,id]);
      await cx.query("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES($1,$2,'support.ticket_status_changed','support_ticket',$3,$4::jsonb,$5)", [randomUUID(),actor,id,JSON.stringify({ status: parsed.data.status }),now]);
      const notificationTitle = parsed.data.status === "resolved" ? "Solicitud resuelta" : parsed.data.status === "pending" ? "Solicitud en espera" : "Solicitud reabierta";
      await cx.query(
        "INSERT INTO support_notification_outbox(id,kind,title,message,href,created_at,audience,recipient_user_id) VALUES($1,$2,$3,$4,$5,$6,'user',$7)",
        ["support:status:" + id + ":" + parsed.data.status + ":" + now.getTime(), "support_status", notificationTitle, "El estado de tu solicitud de soporte ha cambiado a: " + parsed.data.status + ".", "/app/support", now, ticketOwnerId],
      );
      statusChanged = true;
    });
  } else {
    state.sqlite.transaction(() => {
      const ticket = state.sqlite.prepare("SELECT user_id AS userId,status FROM support_tickets WHERE id=?").get(id) as any;
      if (!ticket) return;
      exists = true;
      ticketOwnerId = String(ticket.userId);
      if (ticket.status === parsed.data.status) return;
      const result = state.sqlite.prepare("UPDATE support_tickets SET status=?,updated_at=? WHERE id=?").run(parsed.data.status,now.getTime(),id);
      statusChanged = Number(result.changes) === 1;
      if (statusChanged) {
        state.sqlite.prepare("INSERT INTO audit_log(id,actor_user_id,action,target_type,target_id,meta_json,created_at) VALUES(?,?,'support.ticket_status_changed','support_ticket',?,?,?)").run(randomUUID(),actor,id,JSON.stringify({ status: parsed.data.status }),now.getTime());
        persistNotificationRecord({
          id: "support:status:" + id + ":" + parsed.data.status + ":" + now.getTime(),
          userId: ticketOwnerId,
          kind: "support_status",
          title: parsed.data.status === "resolved" ? "Solicitud resuelta" : parsed.data.status === "pending" ? "Solicitud en espera" : "Solicitud reabierta",
          message: "El estado de tu solicitud de soporte ha cambiado a: " + parsed.data.status + ".",
          href: "/app/support",
        }, now.getTime());
      }
    }).immediate();
  }
  if (!exists) return c.json({ ok: false, error: "ticket_not_found" }, 404);
  if (!statusChanged) return c.json({ ok: true, changed: false });
  if (!isPg()) {
    await createNotificationOnce({
      id: "support:status:" + id + ":" + parsed.data.status + ":" + now.getTime(),
      userId: ticketOwnerId,
      kind: "support_status",
      title: parsed.data.status === "resolved" ? "Solicitud resuelta" : parsed.data.status === "pending" ? "Solicitud en espera" : "Solicitud reabierta",
      message: "El estado de tu solicitud de soporte ha cambiado a: " + parsed.data.status + ".",
      href: "/app/support",
    });
  }
  return c.json({ ok: true, changed: true });
});
