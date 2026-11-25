import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { AeeOutboxLease } from "./outbox.ts";

type Row = Record<string, unknown>;
export interface AeeWorkerReceiptLease {
  eventId: string; workerId: string; owner: string; expiresAt: Date; fencingToken: number;
}
export type AeeWorkerReceiptClaim =
  | { status: "claimed"; lease: AeeWorkerReceiptLease }
  | { status: "completed" }
  | { status: "busy"; expiresAt: Date };
export interface PostgresAeeWorkerReceipts {
  claim(input: { eventId: string; workerId: string; team: string; topic: string;
    payload: Readonly<Record<string, unknown>>; owner: string; now?: Date; leaseMs?: number }): Promise<AeeWorkerReceiptClaim>;
  complete(lease: AeeWorkerReceiptLease, result?: Readonly<Record<string, unknown>>, now?: Date): Promise<void>;
  renewLease(lease: AeeWorkerReceiptLease, now?: Date, leaseMs?: number): Promise<AeeWorkerReceiptLease>;
  completeAndAcknowledge(receiptLease: AeeWorkerReceiptLease, outboxLease: AeeOutboxLease,
    result?: Readonly<Record<string, unknown>>, now?: Date): Promise<void>;
  release(lease: AeeWorkerReceiptLease, now?: Date): Promise<void>;
  reapExpired(now?: Date): Promise<number>;
}
function stable(value: unknown): string {
  const ancestors = new Set<object>();
  let nodes = 0;
  const normalize = (entry: unknown, depth: number): unknown => {
    nodes += 1;
    if (nodes > 10_000 || depth > 16) throw new Error("invalid_worker_receipt_payload");
    if (entry === null || typeof entry === "string" || typeof entry === "boolean") return entry;
    if (typeof entry === "number") {
      if (!Number.isFinite(entry)) throw new Error("invalid_worker_receipt_payload");
      return Object.is(entry, -0) ? 0 : entry;
    }
    if (typeof entry !== "object" || ancestors.has(entry)) {
      throw new Error("invalid_worker_receipt_payload");
    }
    ancestors.add(entry);
    try {
      if (Array.isArray(entry)) {
        if (Object.getPrototypeOf(entry) !== Array.prototype || Object.getOwnPropertySymbols(entry).length) {
          throw new Error("invalid_worker_receipt_payload");
        }
        const descriptors = Object.getOwnPropertyDescriptors(entry);
        const length = (descriptors.length as PropertyDescriptor | undefined)?.value;
        if (!Number.isSafeInteger(length) || length < 0 || length > 10_000
          || Object.keys(descriptors).length !== length + 1) {
          throw new Error("invalid_worker_receipt_payload");
        }
        const result: unknown[] = [];
        for (let index = 0; index < length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor?.enumerable || !("value" in descriptor)) {
            throw new Error("invalid_worker_receipt_payload");
          }
          result.push(normalize(descriptor.value, depth + 1));
        }
        return result;
      }
      const prototype = Object.getPrototypeOf(entry);
      if (prototype !== Object.prototype && prototype !== null) {
        throw new Error("invalid_worker_receipt_payload");
      }
      if (Object.getOwnPropertySymbols(entry).length) throw new Error("invalid_worker_receipt_payload");
      const descriptors = Object.getOwnPropertyDescriptors(entry);
      const result: Record<string, unknown> = {};
      for (const key of Object.keys(descriptors).sort()) {
        const descriptor = descriptors[key];
        if (["__proto__", "prototype", "constructor"].includes(key)
          || !descriptor.enumerable || !("value" in descriptor)) {
          throw new Error("invalid_worker_receipt_payload");
        }
        Object.defineProperty(result, key, {
          value: normalize(descriptor.value, depth + 1),
          enumerable: true, configurable: true, writable: true,
        });
      }
      return result;
    } finally {
      ancestors.delete(entry);
    }
  };
  let encoded: string;
  try {
    encoded = JSON.stringify(normalize(value, 0));
  } catch {
    throw new Error("invalid_worker_receipt_payload");
  }
  if (new TextEncoder().encode(encoded).byteLength > 256 * 1024) {
    throw new Error("invalid_worker_receipt_payload");
  }
  return encoded;
}
/** Serialize result data without executing getters or user-defined toJSON hooks. */
function encode(value: unknown): string {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid_worker_receipt_result");
  }
  try {
    return stable(value);
  } catch {
    throw new Error("invalid_worker_receipt_result");
  }
}
/** Durable per-event/per-worker idempotency receipt. Handlers must still make external effects idempotent. */
export function createPostgresAeeWorkerReceipts(pool: Pool): PostgresAeeWorkerReceipts {
  const time=(d:Date)=>{if(!(d instanceof Date))throw new Error("invalid_worker_receipt_time");const n=d.getTime();if(!Number.isSafeInteger(n))throw new Error("invalid_worker_receipt_time");return n;};
  function assertLease(lease: AeeWorkerReceiptLease): void {
    if (!lease || typeof lease !== "object"
      || typeof lease.eventId !== "string" || !lease.eventId.trim() || lease.eventId.length > 200
      || typeof lease.workerId !== "string" || !lease.workerId.trim() || lease.workerId.length > 120
      || typeof lease.owner !== "string" || !lease.owner.trim() || lease.owner.length > 200
      || !(lease.expiresAt instanceof Date) || !Number.isSafeInteger(lease.expiresAt.getTime())
      || !Number.isSafeInteger(lease.fencingToken) || lease.fencingToken < 1) {
      throw new Error("invalid_worker_receipt_lease");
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
  async function lockOutbox(client: {query: Pool["query"]}, lease: AeeOutboxLease, now: number) {
    const r = await client.query(
      "SELECT status,lease_owner,lease_expires_at_ms,fencing_token FROM aee_worker_outbox WHERE id=$1 FOR UPDATE",
      [lease.id],
    );
    const row = r.rows[0] as Row | undefined;
    if (!row || row.status !== "leased" || row.lease_owner !== lease.owner
      || Number(row.fencing_token) !== lease.fencingToken
      || Number(row.lease_expires_at_ms) !== lease.expiresAt.getTime()
      || Number(row.lease_expires_at_ms) <= now) {
      throw new Error("stale_or_invalid_outbox_lease");
    }
  }
  async function lock(client:{query:Pool["query"]},lease:AeeWorkerReceiptLease,now:number) {
    const r=await client.query("SELECT status,lease_owner,lease_expires_at_ms,fencing_token FROM aee_worker_event_receipts WHERE event_id=$1 AND worker_id=$2 FOR UPDATE",[lease.eventId,lease.workerId]);
    const x=r.rows[0] as Row|undefined;
    if(!x||x.status!=="processing"||x.lease_owner!==lease.owner||Number(x.fencing_token)!==lease.fencingToken
      ||Number(x.lease_expires_at_ms)!==lease.expiresAt.getTime()||Number(x.lease_expires_at_ms)<=now)
      throw new Error("stale_or_invalid_worker_receipt_lease");
  }
  return {
    async claim(input) {
      if (!input || typeof input !== "object" || Array.isArray(input)) {
        throw new Error("invalid_worker_receipt_claim");
      }
      const now=time(input.now??new Date()), leaseMs=input.leaseMs??30_000;
      if(typeof input.eventId!=="string"||!input.eventId.trim()||input.eventId.length>200
        ||typeof input.workerId!=="string"||!input.workerId.trim()||input.workerId.length>120
        ||typeof input.team!=="string"||!input.team.trim()||input.team.length>120
        ||typeof input.topic!=="string"||!input.topic.trim()||input.topic.length>200
        ||typeof input.owner!=="string"||!input.owner.trim()||input.owner.length>200
        ||!input.payload || typeof input.payload!=="object" || Array.isArray(input.payload)
        || (Object.getPrototypeOf(input.payload)!==Object.prototype && Object.getPrototypeOf(input.payload)!==null)
        ||!Number.isSafeInteger(leaseMs)||leaseMs<1||leaseMs>86_400_000
        ||!Number.isSafeInteger(now+leaseMs)||!Number.isFinite(new Date(now+leaseMs).getTime())) {
        throw new Error("invalid_worker_receipt_claim");
      }
      const hash=createHash("sha256").update(stable(input.payload)).digest("hex");
      const c=await pool.connect();
      try {
        await c.query("BEGIN");
        const source=await c.query(`SELECT o.team AS event_team,o.topic AS event_topic,o.payload_json,
          o.status AS event_status,o.lease_owner AS event_lease_owner,o.lease_expires_at_ms AS event_lease_expires_at_ms,
          w.team AS worker_team,w.status AS worker_status
          FROM aee_worker_outbox o CROSS JOIN aee_workers w
          WHERE o.id=$1 AND w.id=$2 FOR SHARE OF o,w`,[input.eventId,input.workerId]);
        const sourceRow=source.rows[0] as Row|undefined;
        if(!sourceRow) throw new Error("worker_receipt_source_or_worker_not_found");
        if(sourceRow.worker_status!=="enabled"||sourceRow.worker_team!==input.team)
          throw new Error("worker_receipt_worker_not_authorized");
        const sourcePayload=typeof sourceRow.payload_json==="string"
          ? JSON.parse(sourceRow.payload_json) as unknown : sourceRow.payload_json;
        if(sourceRow.event_team!==input.team||sourceRow.event_topic!==input.topic
          ||createHash("sha256").update(stable(sourcePayload)).digest("hex")!==hash)
          throw new Error("worker_receipt_event_mismatch");
        const prior=await c.query("SELECT * FROM aee_worker_event_receipts WHERE event_id=$1 AND worker_id=$2 FOR UPDATE",[input.eventId,input.workerId]);
        const row=prior.rows[0] as Row|undefined;
        if(row) {
          if(row.team!==input.team||row.topic!==input.topic||row.payload_hash!==hash) throw new Error("worker_receipt_payload_conflict");
          if(row.status==="completed") { await c.query("COMMIT"); return {status:"completed"} as const; }
          if(Number(row.lease_expires_at_ms)>now) {
            const expiresAt = new Date(Number(row.lease_expires_at_ms));
            await c.query("COMMIT");
            return {status:"busy", expiresAt} as const;
          }
        }
        // A new processing lease requires an active outbox lease held by this
        // same owner. Terminal (completed) and busy redeliveries are answered
        // above so idempotent retries do not depend on the outbox lease state.
        if(sourceRow.event_status!=="leased"
          ||sourceRow.event_lease_owner!==input.owner
          ||Number(sourceRow.event_lease_expires_at_ms)<=now) {
          throw new Error("worker_receipt_outbox_not_active");
        }
        const seq=await c.query("UPDATE aee_worker_receipt_sequence SET fencing_token=fencing_token+1 WHERE id='global' AND fencing_token < 9007199254740991 RETURNING fencing_token");
        if (seq.rowCount !== 1) throw new Error("worker_receipt_fencing_sequence_exhausted_or_missing");
        const token=Number((seq.rows[0] as Row).fencing_token);
        if (!Number.isSafeInteger(token) || token < 1) throw new Error("invalid_worker_receipt_fencing_token");
        const expiresAt=new Date(now+leaseMs);
        if(row) await c.query(`UPDATE aee_worker_event_receipts SET status='processing',lease_owner=$1,lease_expires_at_ms=$2,
          fencing_token=$3,updated_at_ms=$4 WHERE event_id=$5 AND worker_id=$6`,
          [input.owner,expiresAt.getTime(),token,now,input.eventId,input.workerId]);
        else await c.query(`INSERT INTO aee_worker_event_receipts
          (event_id,worker_id,team,topic,payload_hash,status,lease_owner,lease_expires_at_ms,fencing_token,created_at_ms,updated_at_ms)
          VALUES($1,$2,$3,$4,$5,'processing',$6,$7,$8,$9,$9)`,
          [input.eventId,input.workerId,input.team,input.topic,hash,input.owner,expiresAt.getTime(),token,now]);
        await c.query("COMMIT");
        return {status:"claimed",lease:{eventId:input.eventId,workerId:input.workerId,owner:input.owner,expiresAt,fencingToken:token}} as const;
      } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
    },
    async renewLease(lease,now=new Date(),leaseMs=30000) {
      assertLease(lease); const n=time(now);
       if(!Number.isSafeInteger(leaseMs)||leaseMs<1||leaseMs>86_400_000
         ||!Number.isSafeInteger(n+leaseMs)||n+leaseMs>8_640_000_000_000_000) throw new Error("invalid_worker_receipt_renewal");
      const expiresAtMs=n+leaseMs, c=await pool.connect();
      try { await c.query("BEGIN"); await lock(c,lease,n);
        const r=await c.query(`UPDATE aee_worker_event_receipts SET lease_expires_at_ms=$1,updated_at_ms=$2
          WHERE event_id=$3 AND worker_id=$4 AND status='processing' AND lease_owner=$5 AND fencing_token=$6 RETURNING lease_expires_at_ms`,
          [expiresAtMs,n,lease.eventId,lease.workerId,lease.owner,lease.fencingToken]);
        if(r.rowCount!==1) throw new Error("stale_or_invalid_worker_receipt_lease");
        await c.query("COMMIT");
        return {...lease,expiresAt:new Date(expiresAtMs)};
      } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
    },
    async complete(lease,result={},now=new Date()) {
      assertLease(lease);
      const n=time(now), json=encode(result), c=await pool.connect();
      try { await c.query("BEGIN");
        // Match claim()/completeAndAcknowledge(): outbox first, then receipt.
        // This avoids a lock-order inversion with concurrent delivery paths.
        const outbox=await c.query(
          "SELECT status,lease_owner,lease_expires_at_ms FROM aee_worker_outbox WHERE id=$1 FOR UPDATE",
          [lease.eventId],
        );
        const outboxRow=outbox.rows[0] as Row|undefined;
        if(!outboxRow || outboxRow.status!=="leased" || outboxRow.lease_owner!==lease.owner
          || Number(outboxRow.lease_expires_at_ms)<=n) {
          throw new Error("stale_or_invalid_outbox_lease");
        }
        await lock(c,lease,n);
        const r=await c.query(`UPDATE aee_worker_event_receipts SET status='completed',result_json=$1::jsonb,
          lease_owner=NULL,lease_expires_at_ms=NULL,updated_at_ms=$2 WHERE event_id=$3 AND worker_id=$4 AND fencing_token=$5`,
          [json,n,lease.eventId,lease.workerId,lease.fencingToken]);
        if(r.rowCount!==1) throw new Error("stale_or_invalid_worker_receipt_lease");
        await c.query("COMMIT");
      } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
    },
    async completeAndAcknowledge(receiptLease, outboxLease, result = {}, now = new Date()) {
      assertLease(receiptLease);
      assertOutboxLease(outboxLease);
      if (receiptLease.eventId !== outboxLease.id) throw new Error("worker_receipt_outbox_event_mismatch");
      const n = time(now);
      const resultJson = encode(result);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Match claim() lock order (outbox, then receipt) to avoid cross-path deadlocks.
        await lockOutbox(client, outboxLease, n);
        await lock(client, receiptLease, n);
        const receipt = await client.query(
          `UPDATE aee_worker_event_receipts SET status='completed',result_json=$1::jsonb,
            lease_owner=NULL,lease_expires_at_ms=NULL,updated_at_ms=$2
            WHERE event_id=$3 AND worker_id=$4 AND status='processing' AND fencing_token=$5`,
          [resultJson, n, receiptLease.eventId, receiptLease.workerId, receiptLease.fencingToken],
        );
        if (receipt.rowCount !== 1) throw new Error("stale_or_invalid_worker_receipt_lease");
        const outbox = await client.query(
          `UPDATE aee_worker_outbox SET status='delivered',lease_owner=NULL,lease_expires_at_ms=NULL,
            fencing_token=NULL,updated_at_ms=$1
            WHERE id=$2 AND status='leased' AND fencing_token=$3`,
          [n, outboxLease.id, outboxLease.fencingToken],
        );
        if (outbox.rowCount !== 1) throw new Error("stale_or_invalid_outbox_lease");
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
    async release(lease,now=new Date()) {
      assertLease(lease);
      const n=time(now),c=await pool.connect();
      try { await c.query("BEGIN"); await lock(c,lease,n);
        const r=await c.query(`DELETE FROM aee_worker_event_receipts WHERE event_id=$1 AND worker_id=$2 AND status='processing' AND fencing_token=$3`,
          [lease.eventId,lease.workerId,lease.fencingToken]);
        if(r.rowCount!==1) throw new Error("stale_or_invalid_worker_receipt_lease");
        await c.query("COMMIT");
      } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
    },
    async reapExpired(now=new Date()) {
      const n=time(now);
      const r=await pool.query(
        "DELETE FROM aee_worker_event_receipts WHERE status='processing' AND lease_expires_at_ms<=$1",
        [n],
      );
      return r.rowCount??0;
    },
  };
}
