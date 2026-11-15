import type { Pool } from "pg";

export type AeeOutboxStatus = "pending" | "leased" | "delivered" | "dead_letter";
export interface AeeOutboxEvent {
  id: string; team: string; topic: string; payload: Readonly<Record<string, unknown>>;
  status: AeeOutboxStatus; attempts: number; maxAttempts: number;
  availableAt: Date; leaseOwner: string | null; leaseExpiresAt: Date | null;
  fencingToken: number | null; lastError: string | null; createdAt: Date;
}
export interface AeeOutboxLease { id: string; owner: string; expiresAt: Date; fencingToken: number }
type Row = Record<string, unknown>;
function json(value: unknown): string { const v=JSON.stringify(value); if(v===undefined) throw new Error("invalid_outbox_payload"); return v; }
function map(row: Row): AeeOutboxEvent {
  const payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row.payload_json;
  return { id:String(row.id),team:String(row.team),topic:String(row.topic),payload:payload as Record<string,unknown>,
    status:String(row.status) as AeeOutboxStatus,attempts:Number(row.attempts),maxAttempts:Number(row.max_attempts),
    availableAt:new Date(Number(row.available_at_ms)),leaseOwner:row.lease_owner==null?null:String(row.lease_owner),
    leaseExpiresAt:row.lease_expires_at_ms==null?null:new Date(Number(row.lease_expires_at_ms)),
    fencingToken:row.fencing_token==null?null:Number(row.fencing_token),lastError:row.last_error==null?null:String(row.last_error),
    createdAt:new Date(Number(row.created_at_ms)) };
}
export interface PostgresAeeOutbox {
  publish(input:{id:string;team:string;topic:string;payload:Readonly<Record<string,unknown>>;now?:Date;maxAttempts?:number}):Promise<void>;
  claim(owner:string,now?:Date,leaseMs?:number,limit?:number):Promise<Array<{event:AeeOutboxEvent;lease:AeeOutboxLease}>>;
  acknowledge(lease:AeeOutboxLease,now?:Date):Promise<void>;
  retry(lease:AeeOutboxLease,error:string,now?:Date,delayMs?:number):Promise<void>;
  reapExpired(now?:Date):Promise<number>;
  list(status?:AeeOutboxStatus,limit?:number):Promise<AeeOutboxEvent[]>;
}
/** Durable PostgreSQL outbox. Consumers perform delivery only after claiming a fenced lease. */
export function createPostgresAeeOutbox(pool:Pool):PostgresAeeOutbox {
  const timestamp=(d:Date)=>{const n=d.getTime();if(!Number.isSafeInteger(n))throw new Error("invalid_outbox_time");return n;};
  function assertLease(lease:AeeOutboxLease):void {
    if(!lease||typeof lease!=="object"||typeof lease.id!=="string"||!lease.id.trim()||lease.id.length>200
      ||typeof lease.owner!=="string"||!lease.owner.trim()||lease.owner.length>200
      ||!(lease.expiresAt instanceof Date)||!Number.isSafeInteger(lease.expiresAt.getTime())
      ||!Number.isSafeInteger(lease.fencingToken)||lease.fencingToken<1)
      throw new Error("invalid_outbox_lease");
  }
  async function lockLease(client: {query:Pool["query"]}, lease:AeeOutboxLease, now:number) {
    const r=await client.query("SELECT status,lease_owner,lease_expires_at_ms,fencing_token FROM aee_worker_outbox WHERE id=$1 FOR UPDATE",[lease.id]);
    const x=r.rows[0] as Row|undefined;
    if(!x||x.status!=="leased"||x.lease_owner!==lease.owner||Number(x.fencing_token)!==lease.fencingToken
      ||Number(x.lease_expires_at_ms)!==lease.expiresAt.getTime()||Number(x.lease_expires_at_ms)<=now)
      throw new Error("stale_or_invalid_outbox_lease");
  }
  return {
    async publish(input) {
      const now=timestamp(input.now??new Date()); const max=input.maxAttempts??8;
      if(typeof input.id!=="string"||!input.id.trim()||input.id.length>200||typeof input.team!=="string"||!input.team.trim()||input.team.length>120||typeof input.topic!=="string"||!input.topic.trim()||input.topic.length>200||!input.payload||typeof input.payload!=="object"||Array.isArray(input.payload)||!Number.isSafeInteger(max)||max<1||max>1000) throw new Error("invalid_outbox_event");
      await pool.query(`INSERT INTO aee_worker_outbox(id,team,topic,payload_json,status,attempts,max_attempts,available_at_ms,created_at_ms,updated_at_ms)
        VALUES($1,$2,$3,$4::jsonb,'pending',0,$5,$6,$6,$6)`,[input.id,input.team,input.topic,json(input.payload),max,now]);
    },
    async claim(owner,now=new Date(),leaseMs=30000,limit=20) {
      const n=timestamp(now); if(typeof owner!=="string"||!owner.trim()||owner.length>200||!Number.isSafeInteger(leaseMs)||leaseMs<1||leaseMs>86400000||!Number.isSafeInteger(limit)||limit<1||limit>100) throw new Error("invalid_outbox_claim");
      const c=await pool.connect(); try { await c.query("BEGIN");
        const rows=await c.query("SELECT * FROM aee_worker_outbox WHERE status='pending' AND available_at_ms<=$1 AND attempts<max_attempts ORDER BY available_at_ms,created_at_ms,id FOR UPDATE SKIP LOCKED LIMIT $2",[n,limit]);
        const claimed=[] as Array<{event:AeeOutboxEvent;lease:AeeOutboxLease}>;
        for(const raw of rows.rows as Row[]) {
          const expiresAt=new Date(n+leaseMs);
          const seq=await c.query("UPDATE aee_worker_outbox_sequence SET fencing_token=fencing_token+1 WHERE id='global' RETURNING fencing_token");
          const token=Number((seq.rows[0] as Row).fencing_token);
          const upd=await c.query("UPDATE aee_worker_outbox SET status='leased',attempts=attempts+1,lease_owner=$1,lease_expires_at_ms=$2,fencing_token=$3,updated_at_ms=$4 WHERE id=$5 AND status='pending' RETURNING *",[owner,expiresAt.getTime(),token,n,raw.id]);
          if(upd.rowCount===1) {const row=upd.rows[0] as Row;claimed.push({event:map(row),lease:{id:String(row.id),owner,expiresAt,fencingToken:token}});}
        }
        await c.query("COMMIT");return claimed;
      } catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;} finally{c.release();}
    },
    async acknowledge(lease,now=new Date()) {assertLease(lease);const n=timestamp(now),c=await pool.connect();try{await c.query("BEGIN");await lockLease(c,lease,n);
      const r=await c.query("UPDATE aee_worker_outbox SET status='delivered',lease_owner=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$1 WHERE id=$2 AND status='leased' AND fencing_token=$3",[n,lease.id,lease.fencingToken]);
      if(r.rowCount!==1)throw new Error("stale_or_invalid_outbox_lease");await c.query("COMMIT");
      }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}},
    async retry(lease,error,now=new Date(),delayMs=1000) {assertLease(lease);const n=timestamp(now);if(typeof error!=="string"||error.length>10000||!Number.isSafeInteger(delayMs)||delayMs<0||delayMs>86400000||!Number.isSafeInteger(n+delayMs))throw new Error("invalid_retry_input");const c=await pool.connect();try{await c.query("BEGIN");await lockLease(c,lease,n);
      const r=await c.query(`UPDATE aee_worker_outbox SET status=CASE WHEN attempts>=max_attempts THEN 'dead_letter' ELSE 'pending' END,
        available_at_ms=$1,last_error=$2,lease_owner=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$3
        WHERE id=$4 AND status='leased' AND fencing_token=$5`,[n+delayMs,error.slice(0,2000),n,lease.id,lease.fencingToken]);
      if(r.rowCount!==1)throw new Error("stale_or_invalid_outbox_lease");await c.query("COMMIT");
      }catch(e){await c.query("ROLLBACK").catch(()=>{});throw e;}finally{c.release();}},
    async reapExpired(now=new Date()) {const n=timestamp(now);const r=await pool.query(`UPDATE aee_worker_outbox SET status=CASE WHEN attempts>=max_attempts THEN 'dead_letter' ELSE 'pending' END,
      available_at_ms=$1,last_error='lease_expired',lease_owner=NULL,lease_expires_at_ms=NULL,fencing_token=NULL,updated_at_ms=$1
      WHERE status='leased' AND lease_expires_at_ms<=$1`,[n]);return r.rowCount??0;},
    async list(status,limit=100) {if((status!==undefined&&!["pending","leased","delivered","dead_letter"].includes(status))||!Number.isSafeInteger(limit)||limit<1||limit>500)throw new Error("invalid_outbox_limit");
      const r=status===undefined?await pool.query("SELECT * FROM aee_worker_outbox ORDER BY created_at_ms,id LIMIT $1",[limit]):
        await pool.query("SELECT * FROM aee_worker_outbox WHERE status=$1 ORDER BY created_at_ms,id LIMIT $2",[status,limit]);
      return (r.rows as Row[]).map(map);}
  };
}
