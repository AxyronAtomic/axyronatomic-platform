import { state } from "./state.ts";
import { isPg, pg } from "./db.ts";
import { eq } from "drizzle-orm";
import { users } from "@axyron/db";
import { sendNotificationEmail } from "./email.ts";

type NotificationInput = {
  id: string;
  userId: string;
  kind: string;
  title: string;
  message: string;
  href?: string | null;
};

/**
 * Persist once, then send one idempotent transactional email to the verified
 * account address. Email failures never block the business operation.
 */
export function persistNotificationRecord(input: NotificationInput, createdAt = Date.now()): void {
  if (isPg()) throw new Error("persistNotificationRecord_requires_sqlite");
  state.sqlite.prepare(
    "INSERT OR IGNORE INTO user_notifications(id,user_id,kind,title,message,href,created_at) VALUES(?,?,?,?,?,?,?)",
  ).run(input.id, input.userId, input.kind, input.title, input.message, input.href ?? null, createdAt);
}

export async function createNotificationOnce(input: NotificationInput): Promise<void> {
  let inserted = false;
  if (isPg()) {
    await pg().query(
      "CREATE TABLE IF NOT EXISTS user_notifications (id text PRIMARY KEY,user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind text NOT NULL,title text NOT NULL,message text NOT NULL,href text,read_at timestamptz,created_at timestamptz NOT NULL)",
    );
    await pg().query(
      "CREATE INDEX IF NOT EXISTS user_notifications_user_created_idx ON user_notifications(user_id,created_at DESC); CREATE INDEX IF NOT EXISTS user_notifications_unread_idx ON user_notifications(user_id,read_at) WHERE read_at IS NULL",
    );
    const result = await pg().query(
      "INSERT INTO user_notifications(id,user_id,kind,title,message,href,created_at) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING",
      [input.id, input.userId, input.kind, input.title, input.message, input.href ?? null, new Date()],
    );
    inserted = result.rowCount === 1;
  } else {
    state.sqlite.exec(
      "CREATE TABLE IF NOT EXISTS user_notifications (id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,kind TEXT NOT NULL,title TEXT NOT NULL,message TEXT NOT NULL,href TEXT,read_at INTEGER,created_at INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS user_notifications_user_created_idx ON user_notifications(user_id,created_at DESC); CREATE INDEX IF NOT EXISTS user_notifications_unread_idx ON user_notifications(user_id,read_at);",
    );
    const result = state.sqlite.prepare(
      "INSERT OR IGNORE INTO user_notifications(id,user_id,kind,title,message,href,created_at) VALUES(?,?,?,?,?,?,?)",
    ).run(input.id, input.userId, input.kind, input.title, input.message, input.href ?? null, Date.now());
    inserted = Number(result.changes) === 1;
  }

  // A duplicate event may be a retry after persistence succeeded but email delivery failed.
  // Confirm ownership before retrying; the Resend idempotency key prevents duplicate sends.
  if (!inserted) {
    const existing = isPg()
      ? (await pg().query(
          "SELECT id,title,message,href FROM user_notifications WHERE id=$1 AND user_id=$2 AND kind=$3 LIMIT 1",
          [input.id, input.userId, input.kind],
        )).rows[0]
      : state.sqlite.prepare(
          "SELECT id,title,message,href FROM user_notifications WHERE id=? AND user_id=? AND kind=? LIMIT 1",
        ).get(input.id, input.userId, input.kind);
    // A reused event ID must never send a different email from the persisted in-app event.
    if (
      !existing ||
      existing.title !== input.title ||
      existing.message !== input.message ||
      (existing.href ?? null) !== (input.href ?? null)
    ) return;
  }
  try {
    const account = isPg()
      ? (await pg().query("SELECT email, email_verified_at FROM users WHERE id=$1 LIMIT 1", [input.userId])).rows[0]
      : state.db.select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, input.userId)).get();
    const verifiedAt = account?.email_verified_at ?? account?.emailVerifiedAt;
    if (!account?.email || !verifiedAt) return;
    const delivery = await sendNotificationEmail({
      id: input.id,
      to: account.email,
      title: input.title,
      message: input.message,
      href: input.href,
    });
    if (delivery !== "sent") {
      console.warn("[notifications] email delivery not completed", { kind: input.kind, delivery });
    }
  } catch (error) {
    console.error("[notifications] unable to send email notification", {
      kind: input.kind,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
