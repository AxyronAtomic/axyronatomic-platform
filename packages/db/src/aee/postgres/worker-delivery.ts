import type { Pool } from "pg";
import type { AeeOutboxLease } from "./outbox.ts";
import type { AeeWorkerReceiptLease } from "./worker-receipts.ts";

type Row = Record<string, unknown>;

/**
 * Atomically commits a worker receipt and its outbox acknowledgement.
 * Both records move forward together or neither change.
 */
export interface PostgresAeeWorkerDeliveryCoordinator {
  completeAndAcknowledge(
    receipt: AeeWorkerReceiptLease,
    outbox: AeeOutboxLease,
    result?: Readonly<Record<string, unknown>>,
    now?: Date,
  ): Promise<void>;
  acknowledgeCompletedAndAcknowledge(
    receipt: { eventId: string; workerId: string },
    outbox: AeeOutboxLease,
    now?: Date,
  ): Promise<void>;
}

export function createPostgresAeeWorkerDeliveryCoordinator(
  pool: Pool,
): PostgresAeeWorkerDeliveryCoordinator {
  const timestamp = (date: Date): number => {
    const value = date.getTime();
    if (!Number.isSafeInteger(value)) throw new Error("invalid_worker_delivery_time");
    return value;
  };

  return {
    async acknowledgeCompletedAndAcknowledge(receipt, outbox, now = new Date()) {
      const current = timestamp(now);
      if (!receipt.eventId.trim() || !receipt.workerId.trim() || receipt.eventId !== outbox.id) {
        throw new Error("worker_delivery_lease_identity_mismatch");
      }
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const outboxRow = await client.query(
          `SELECT status, lease_owner, lease_expires_at_ms, fencing_token
           FROM aee_worker_outbox WHERE id = $1 FOR UPDATE`,
          [outbox.id],
        );
        const o = outboxRow.rows[0] as Row | undefined;
        if (!o || o.status !== "leased" || o.lease_owner !== outbox.owner
          || Number(o.fencing_token) !== outbox.fencingToken
          || Number(o.lease_expires_at_ms) !== outbox.expiresAt.getTime()
          || Number(o.lease_expires_at_ms) <= current) {
          throw new Error("stale_or_invalid_outbox_lease");
        }
        const receiptRow = await client.query(
          `SELECT status FROM aee_worker_event_receipts
           WHERE event_id = $1 AND worker_id = $2 FOR UPDATE`,
          [receipt.eventId, receipt.workerId],
        );
        if ((receiptRow.rows[0] as Row | undefined)?.status !== "completed") {
          throw new Error("worker_receipt_not_completed");
        }
        const delivered = await client.query(
          `UPDATE aee_worker_outbox
           SET status = 'delivered', lease_owner = NULL, lease_expires_at_ms = NULL,
               fencing_token = NULL, updated_at_ms = $1
           WHERE id = $2 AND status = 'leased' AND fencing_token = $3`,
          [current, outbox.id, outbox.fencingToken],
        );
        if (delivered.rowCount !== 1) throw new Error("stale_or_invalid_outbox_lease");
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async completeAndAcknowledge(receipt, outbox, result = {}, now = new Date()) {
      const current = timestamp(now);
      const encoded = JSON.stringify(result);
      if (encoded === undefined) throw new Error("invalid_worker_receipt_result");
      if (receipt.eventId !== outbox.id || receipt.owner !== outbox.owner) {
        throw new Error("worker_delivery_lease_identity_mismatch");
      }

      const client = await pool.connect();
      try {
        await client.query("BEGIN");

        // Match claim() lock order: outbox first, then receipt, to avoid deadlocks.
        const outboxRow = await client.query(
          `SELECT status, lease_owner, lease_expires_at_ms, fencing_token
           FROM aee_worker_outbox WHERE id = $1 FOR UPDATE`,
          [outbox.id],
        );
        const o = outboxRow.rows[0] as Row | undefined;
        if (!o || o.status !== "leased" || o.lease_owner !== outbox.owner
          || Number(o.fencing_token) !== outbox.fencingToken
          || Number(o.lease_expires_at_ms) !== outbox.expiresAt.getTime()
          || Number(o.lease_expires_at_ms) <= current) {
          throw new Error("stale_or_invalid_outbox_lease");
        }

        const receiptRow = await client.query(
          `SELECT status, lease_owner, lease_expires_at_ms, fencing_token
           FROM aee_worker_event_receipts
           WHERE event_id = $1 AND worker_id = $2
           FOR UPDATE`,
          [receipt.eventId, receipt.workerId],
        );
        const r = receiptRow.rows[0] as Row | undefined;
        if (!r || r.status !== "processing" || r.lease_owner !== receipt.owner
          || Number(r.fencing_token) !== receipt.fencingToken
          || Number(r.lease_expires_at_ms) !== receipt.expiresAt.getTime()
          || Number(r.lease_expires_at_ms) <= current) {
          throw new Error("stale_or_invalid_worker_receipt_lease");
        }

        const completed = await client.query(
          `UPDATE aee_worker_event_receipts
           SET status = 'completed', result_json = $1::jsonb,
               lease_owner = NULL, lease_expires_at_ms = NULL, updated_at_ms = $2
           WHERE event_id = $3 AND worker_id = $4 AND status = 'processing'
             AND fencing_token = $5`,
          [encoded, current, receipt.eventId, receipt.workerId, receipt.fencingToken],
        );
        if (completed.rowCount !== 1) throw new Error("stale_or_invalid_worker_receipt_lease");

        const delivered = await client.query(
          `UPDATE aee_worker_outbox
           SET status = 'delivered', lease_owner = NULL, lease_expires_at_ms = NULL,
               fencing_token = NULL, updated_at_ms = $1
           WHERE id = $2 AND status = 'leased' AND fencing_token = $3`,
          [current, outbox.id, outbox.fencingToken],
        );
        if (delivered.rowCount !== 1) throw new Error("stale_or_invalid_outbox_lease");

        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
