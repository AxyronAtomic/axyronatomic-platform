import { createHash } from "node:crypto";
import type { Pool } from "pg";

type Row = Record<string, unknown>;
export interface AeeWorkerReceiptLease {
  eventId: string; workerId: string; owner: string; expiresAt: Date; fencingToken: number;
}
export type AeeWorkerReceiptClaim =
  | { status: "claimed"; lease: AeeWorkerReceiptLease }
  | { status: "completed" }
  | { status: "busy" };
export interface PostgresAeeWorkerReceipts {
  claim(input: { eventId: string; workerId: string; team: string; topic: string;
    payload: Readonly<Record<string, unknown>>; owner: string; now?: Date; leaseMs?: number }): Promise<AeeWorkerReceiptClaim>;
  complete(lease: AeeWorkerReceiptLease, result?: Readonly<Record<string, unknown>>, now?: Date): Promise<void>;
  release(lease: AeeWorkerReceiptLease, now?: Date): Promise<void>;
  reapExpired(now?: Date): Promise<number>;
}
function stable(value: unknown): string {
  if (value === null || typeof value !== "object") {
    const v=JSON.stringify(value); if(v===undefined) throw new Error("invalid_worker_receipt_payload"); return v;
  }
  if(Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.entries(value as Record<string,unknown>).sort(([a],[b])=>a.localeCompare(b))
    .map(([k,v])=>`${JSON.stringify(k)}:${stable(v)}`).join(",")}}`;
}
function encode(value: unknown): string { const v=JSON.stringify(value); if(v===undefined) throw new Error("invalid_worker_receipt_result"); return v; }
/** Durable per-event/per-worker idempotency receipt. Handlers must still make external effects idempotent. */
export function createPostgresAeeWorkerReceipts(pool: Pool): PostgresAeeWorkerReceipts {
  const time=(d:Date)=>{const n=d.getTime();if(!Number.isSafeInteger(n))throw new Error("invalid_worker_receipt_time");return n;};
  async function lock(client:{query:Pool["query"]},lease:AeeWorkerReceiptLease,now:number) {
    const r=await client.query("SELECT status,lease_owner,lease_expires_at_ms,fencing_token FROM aee_worker_event_receipts WHERE event_id=$1 AND worker_id=$2 FOR UPDATE",[lease.eventId,lease.workerId]);
    const x=r.rows[0] as Row|undefined;
    if(!x||x.status!=="processing"||x.lease_owner!==lease.owner||Number(x.fencing_token)!==lease.fencingToken
      ||Number(x.lease_expires_at_ms)!==lease.expiresAt.getTime()||Number(x.lease_expires_at_ms)<=now)
      throw new Error("stale_or_invalid_worker_receipt_lease");
  }
  return {
    async claim(input) {
      const now=time(input.now??new Date()), leaseMs=input.leaseMs??30_000;
      if(!input.eventId.trim()||!input.workerId.trim()||!input.team.trim()||!input.topic.trim()||!input.owner.trim()
        ||!Number.isSafeInteger(leaseMs)||leaseMs<1) throw new Error("invalid_worker_receipt_claim");
      const hash=createHash("sha256").update(stable(input.payload)).digest("hex");
      const c=await pool.connect();
      try {
        await c.query("BEGIN");
        const source=await c.query(`SELECT o.team AS event_team,o.topic AS event_topic,o.payload_json,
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
          if(Number(row.lease_expires_at_ms)>now) { await c.query("COMMIT"); return {status:"busy"} as const; }
        }
        const seq=await c.query("UPDATE aee_worker_receipt_sequence SET fencing_token=fencing_token+1 WHERE id='global' RETURNING fencing_token");
        const token=Number((seq.rows[0] as Row).fencing_token), expiresAt=new Date(now+leaseMs);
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
    async complete(lease,result={},now=new Date()) {
      const n=time(now), json=encode(result), c=await pool.connect();
      try { await c.query("BEGIN"); await lock(c,lease,n);
        const r=await c.query(`UPDATE aee_worker_event_receipts SET status='completed',result_json=$1::jsonb,
          lease_owner=NULL,lease_expires_at_ms=NULL,updated_at_ms=$2 WHERE event_id=$3 AND worker_id=$4 AND fencing_token=$5`,
          [json,n,lease.eventId,lease.workerId,lease.fencingToken]);
        if(r.rowCount!==1) throw new Error("stale_or_invalid_worker_receipt_lease");
        await c.query("COMMIT");
      } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
    },
    async release(lease,now=new Date()) {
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
        "UPDATE aee_worker_event_receipts SET lease_owner=NULL,lease_expires_at_ms=NULL,updated_at_ms=$1 WHERE status='processing' AND lease_expires_at_ms<=$1",
        [n],
      );
      return r.rowCount??0;
    },
  };
}
