import type { Pool } from "pg";
import { randomUUID } from "node:crypto";
import { createNotificationOnce } from "./notifications.ts";

const MAX_ATTEMPTS = 8;
const LEASE_MS = 30_000;
const BATCH_SIZE = 10;

interface SupportNotificationEvent {
  id: string;
  kind: string;
  title: string;
  message: string;
  href: string;
  attempts: number;
  audience: "admins" | "user";
  recipient_user_id: string | null;
}

export interface SupportNotificationOutboxRunner {
  start(): void;
  stopAndWait(): Promise<void>;
}

export function createSupportNotificationOutboxRunner(pool: Pool): SupportNotificationOutboxRunner {
  const owner = `api-support-outbox-${randomUUID()}`;
  let timer: ReturnType<typeof setInterval> | undefined;
  let running = false;
  let stopped = false;

  async function claim(): Promise<SupportNotificationEvent | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `UPDATE support_notification_outbox
         SET status = CASE WHEN attempts >= $1 THEN 'dead_letter' ELSE 'pending' END,
             available_at = CASE WHEN attempts >= $1 THEN available_at ELSE now() END,
             lease_owner = NULL, lease_expires_at = NULL,
             processed_at = CASE WHEN attempts >= $1 THEN now() ELSE processed_at END,
             last_error = COALESCE(last_error, 'lease_expired')
         WHERE status = 'processing' AND lease_expires_at <= now()`,
        [MAX_ATTEMPTS],
      );
      const result = await client.query(
        `WITH candidate AS (
           SELECT id FROM support_notification_outbox
           WHERE status = 'pending' AND available_at <= now() AND attempts < $1
           ORDER BY available_at ASC, created_at ASC
           LIMIT 1 FOR UPDATE SKIP LOCKED
         )
         UPDATE support_notification_outbox AS event
         SET status = 'processing', attempts = event.attempts + 1,
             lease_owner = $2, lease_expires_at = now() + ($3 * interval '1 millisecond'),
             last_error = NULL
         FROM candidate WHERE event.id = candidate.id
         RETURNING event.id,event.kind,event.title,event.message,event.href,event.attempts,event.audience,event.recipient_user_id`,
        [MAX_ATTEMPTS, owner, LEASE_MS],
      );
      await client.query("COMMIT");
      return (result.rows[0] as SupportNotificationEvent | undefined) ?? null;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function markDelivered(event: SupportNotificationEvent) {
    const result = await pool.query(
      `UPDATE support_notification_outbox
       SET status='delivered', lease_owner=NULL, lease_expires_at=NULL,
           processed_at=now(), last_error=NULL
       WHERE id=$1 AND status='processing' AND lease_owner=$2`,
      [event.id, owner],
    );
    if (result.rowCount !== 1) throw new Error("support_outbox_lease_lost_before_ack");
  }

  async function markFailed(event: SupportNotificationEvent, error: unknown) {
    const message = (error instanceof Error ? error.message : String(error)).replace(/[\\r\\n\\t]+/g, " ").slice(0, 1000);
    const deadLetter = event.attempts >= MAX_ATTEMPTS;
    const delaySeconds = Math.min(3600, 5 * (2 ** Math.max(0, event.attempts - 1)));
    const result = await pool.query(
      `UPDATE support_notification_outbox
       SET status=$3, available_at=CASE WHEN $3='pending' THEN now() + ($4 * interval '1 second') ELSE available_at END,
           lease_owner=NULL, lease_expires_at=NULL,
           processed_at=CASE WHEN $3='dead_letter' THEN now() ELSE NULL END,
           last_error=$5
       WHERE id=$1 AND status='processing' AND lease_owner=$2`,
      [event.id, owner, deadLetter ? "dead_letter" : "pending", delaySeconds, message],
    );
    if (result.rowCount !== 1) {
      console.warn("support_notification_outbox_failure_ack_lost", { eventId: event.id });
    }
  }

  async function deliver(event: SupportNotificationEvent) {
    const recipients = event.audience === "user"
      ? (event.recipient_user_id ? [{ id: event.recipient_user_id }] : [])
      : (await pool.query(
          "SELECT id FROM users WHERE role='admin' AND status='active' ORDER BY id ASC",
        )).rows as Array<{ id: string }>;
    if (event.audience === "user" && !event.recipient_user_id) {
      throw new Error("support_outbox_customer_recipient_missing");
    }
    const results = await Promise.allSettled(recipients.map((recipient) => createNotificationOnce({
      id: event.id + ":" + String(recipient.id),
      userId: String(recipient.id),
      kind: event.kind,
      title: event.title,
      message: event.message,
      href: event.href,
    })));
    const failures = results.filter((result) => result.status === "rejected");
    if (failures.length) throw new Error(`support_notification_delivery_failed:${failures.length}/${recipients.length}`);
  }

  async function tick() {
    if (running || stopped) return;
    running = true;
    try {
      for (let count = 0; count < BATCH_SIZE && !stopped; count++) {
        const event = await claim();
        if (!event) break;
        try {
          await deliver(event);
          await markDelivered(event);
        } catch (error) {
          await markFailed(event, error);
          console.error("support_notification_outbox_delivery_failed", {
            eventId: event.id,
            attempts: event.attempts,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    } catch (error) {
      console.error("support_notification_outbox_worker_failed", {
        owner,
        error: error instanceof Error ? error.message : String(error),
      });
    } finally {
      running = false;
    }
  }

  return {
    start() {
      if (timer || stopped) return;
      timer = setInterval(() => { void tick(); }, 5_000);
      timer.unref();
      void tick();
    },
    async stopAndWait() {
      stopped = true;
      if (timer) {
        clearInterval(timer);
        timer = undefined;
      }
      while (running) await new Promise((resolve) => setTimeout(resolve, 25));
    },
  };
}
