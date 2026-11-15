import type { Pool } from "pg";
import type { AeeOutboxLease } from "./outbox.ts";
import type { AeeWorkerReceiptLease } from "./worker-receipts.ts";

type Row = Record<string, unknown>;

const MAX_RESULT_BYTES = 256 * 1024;
const MAX_RESULT_DEPTH = 16;
const MAX_RESULT_NODES = 10_000;

function encodeResult(value: unknown): string {
  let nodes = 0;
  const visit = (input: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > MAX_RESULT_NODES || depth > MAX_RESULT_DEPTH) throw new Error("invalid_worker_receipt_result");
    if (input === null || typeof input === "boolean" || typeof input === "string") return input;
    if (typeof input === "number") {
      if (!Number.isFinite(input)) throw new Error("invalid_worker_receipt_result");
      return input;
    }
    if (!input || typeof input !== "object" || Object.getOwnPropertySymbols(input).length) {
      throw new Error("invalid_worker_receipt_result");
    }
    if (Array.isArray(input)) {
      if (Object.getPrototypeOf(input) !== Array.prototype) throw new Error("invalid_worker_receipt_result");
      const descriptors = Object.getOwnPropertyDescriptors(input);
      const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_RESULT_NODES) {
        throw new Error("invalid_worker_receipt_result");
      }
      const keys = Object.keys(descriptors).filter(key => key !== "length");
      if (keys.length !== length || keys.some(key => !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length)) {
        throw new Error("invalid_worker_receipt_result");
      }
      const result: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        const descriptor = descriptors[String(index)];
        if (!descriptor?.enumerable || !("value" in descriptor)) throw new Error("invalid_worker_receipt_result");
        result.push(visit(descriptor.value, depth + 1));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(input);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("invalid_worker_receipt_result");
    const descriptors = Object.getOwnPropertyDescriptors(input);
    const result: Record<string, unknown> = Object.create(null);
    for (const key of Reflect.ownKeys(descriptors)) {
      if (typeof key !== "string" || ["__proto__", "prototype", "constructor"].includes(key)) {
        throw new Error("invalid_worker_receipt_result");
      }
      const descriptor = descriptors[key];
      if (!descriptor.enumerable || !("value" in descriptor)) throw new Error("invalid_worker_receipt_result");
      result[key] = visit(descriptor.value, depth + 1);
    }
    return result;
  };
  try {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid_worker_receipt_result");
    const encoded = JSON.stringify(visit(value, 0));
    if (encoded === undefined || new TextEncoder().encode(encoded).byteLength > MAX_RESULT_BYTES) {
      throw new Error("invalid_worker_receipt_result");
    }
    return encoded;
  } catch {
    throw new Error("invalid_worker_receipt_result");
  }
}

function assertOutboxLease(lease: AeeOutboxLease): void {
  if (!lease || typeof lease !== "object"
    || typeof lease.id !== "string" || !lease.id.trim() || lease.id.length > 200
    || typeof lease.owner !== "string" || !lease.owner.trim() || lease.owner.length > 200
    || !(lease.expiresAt instanceof Date) || !Number.isSafeInteger(lease.expiresAt.getTime())
    || !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1) {
    throw new Error("invalid_outbox_lease");
  }
}

function assertReceiptLease(lease: AeeWorkerReceiptLease): void {
  if (!lease || typeof lease !== "object"
    || typeof lease.eventId !== "string" || !lease.eventId.trim() || lease.eventId.length > 200
    || typeof lease.workerId !== "string" || !lease.workerId.trim() || lease.workerId.length > 120
    || typeof lease.owner !== "string" || !lease.owner.trim() || lease.owner.length > 200
    || !(lease.expiresAt instanceof Date) || !Number.isSafeInteger(lease.expiresAt.getTime())
    || !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1) {
    throw new Error("invalid_worker_receipt_lease");
  }
}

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
      assertOutboxLease(outbox);
      if (!receipt || typeof receipt.eventId !== "string" || !receipt.eventId.trim()
        || receipt.eventId.length > 200
        || typeof receipt.workerId !== "string" || !receipt.workerId.trim()
        || receipt.workerId.length > 120) {
        throw new Error("invalid_worker_receipt_identity");
      }
      const current = timestamp(now);
      if (receipt.eventId !== outbox.id) {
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
      assertReceiptLease(receipt);
      assertOutboxLease(outbox);
      const current = timestamp(now);
      const encoded = encodeResult(result);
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
