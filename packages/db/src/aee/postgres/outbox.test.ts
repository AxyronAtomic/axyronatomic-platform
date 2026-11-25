import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createPostgresAeeOutbox } from "./outbox.ts";
import { createIsolatedPgPool,loadCorePgMigrations,migratePostgresPool } from "../../migrate-postgres.ts";
const url=process.env.TEST_DATABASE_URL||process.env.AXYRON_TEST_DATABASE_URL||"";
const enabled=!!url&&/^postgres(ql)?:\/\//i.test(url);
if(process.env.CI==="true"&&!enabled)throw new Error("CI_requires_TEST_DATABASE_URL_isolated_postgres");
async function withOutbox(fn:(outbox:ReturnType<typeof createPostgresAeeOutbox>)=>Promise<void>):Promise<void>{
 const pool=await createIsolatedPgPool(url);
 try{await migratePostgresPool(pool,loadCorePgMigrations());await fn(createPostgresAeeOutbox(pool));}
 finally{await pool.end();}
}
test("outbox lease renewal rejects a Date-range overflow before database access", async () => {
  let connected = false;
  const outbox = createPostgresAeeOutbox({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const lease = {
    id: "event-1", owner: "consumer-1",
    expiresAt: new Date(8_640_000_000_000_000 - 1_000), fencingToken: 1,
  };
  await assert.rejects(
    outbox.renewLease(lease, new Date(8_640_000_000_000_000 - 500), 1_000),
    /invalid_outbox_lease_renewal/,
  );
  assert.equal(connected, false);
});

test("outbox retry rejects a Date-range overflow before database access", async () => {
  let connected = false;
  const outbox = createPostgresAeeOutbox({
    async connect() { connected = true; throw new Error("database_must_not_be_reached"); },
  } as never);
  const lease = {
    id: "event-1", owner: "consumer-1",
    expiresAt: new Date(8_640_000_000_000_000 - 1_000), fencingToken: 1,
  };
  await assert.rejects(
    outbox.retry(lease, "temporary", new Date(8_640_000_000_000_000 - 500), 1_000),
    /invalid_retry_input/,
  );
  assert.equal(connected, false);
});

test("outbox migration is loaded exactly once",()=>{const ids=loadCorePgMigrations().map(x=>x.id);assert.equal(ids.filter(x=>x==="0015_aee_worker_outbox").length,1);});
test("PostgreSQL outbox rejects malformed runtime inputs before database access",async()=>{
 const outbox=createPostgresAeeOutbox({} as any);const now=new Date("2030-01-01T00:00:00Z");
 await assert.rejects(outbox.publish({id:"event",team:"security",topic:"task.created",payload:[] as any,now}),/invalid_outbox_event/);
 await assert.rejects(outbox.claim({} as any,now),/invalid_outbox_claim/);
 await assert.rejects(outbox.claim("worker",new Date(8_640_000_000_000_000),86_400_000,1),/invalid_outbox_(claim|time)/);
 await assert.rejects(outbox.retry({id:"e",owner:"worker",expiresAt:now,fencingToken:1},"bad",now,-1),/invalid_retry_input/);
})
test("PostgreSQL outbox rejects executable and non-JSON payload properties before database access", async () => {
  let getterCalls = 0;
  const pool = { query: async () => { throw new Error("database_must_not_be_called"); } } as any;
  const outbox = createPostgresAeeOutbox(pool);
  const accessorPayload = Object.defineProperty({}, "secret", { enumerable: true, get() { getterCalls += 1; return "executed"; } });
  await assert.rejects(outbox.publish({ id: "event-accessor", team: "security", topic: "task.created", payload: accessorPayload }), /invalid_outbox_payload/);
  assert.equal(getterCalls, 0);
  const cyclic: Record<string, unknown> = {}; cyclic.self = cyclic;
  await assert.rejects(outbox.publish({ id: "event-cycle", team: "security", topic: "task.created", payload: cyclic }), /invalid_outbox_payload/);
  await assert.rejects(outbox.publish({ id: "event-prototype", team: "security", topic: "task.created", payload: Object.create({ inherited: true }) }), /invalid_outbox_payload/);
  await assert.rejects(outbox.publish({ id: "event-expanded", team: "security", topic: "task.created", payload: { value: String.fromCharCode(10).repeat(50_000) } }), /invalid_outbox_payload/);
});
test("PostgreSQL outbox validates leases and status filters before database access",async()=>{
 const outbox=createPostgresAeeOutbox({} as any);const now=new Date("2030-01-01T00:00:00Z");
 await assert.rejects(outbox.acknowledge({id:"",owner:"worker",expiresAt:now,fencingToken:1},now),/invalid_outbox_lease/);
 await assert.rejects(outbox.retry({id:"event",owner:"worker",expiresAt:now,fencingToken:0},"failure",now),/invalid_outbox_lease/);
 await assert.rejects(outbox.list("unknown" as any),/invalid_outbox_limit/);
});;
test("PostgreSQL outbox claims, acknowledges and rejects stale leases",{skip:!enabled&&"isolated PostgreSQL is not configured"},async()=>{
 const pool=await createIsolatedPgPool(url);try{await migratePostgresPool(pool,loadCorePgMigrations());const outbox=createPostgresAeeOutbox(pool);
 const id=randomUUID();const now=new Date("2030-01-01T00:00:00Z");await outbox.publish({id,team:"security",topic:"task.completed",payload:{taskId:"task-1"},now});
 const [claim]=await outbox.claim("dispatcher-a",now,1000);assert.ok(claim);assert.equal(claim.event.id,id);
 await assert.rejects(outbox.acknowledge({...claim.lease,fencingToken:claim.lease.fencingToken+1},new Date(now.getTime()+1)),/stale_or_invalid_outbox_lease/);
 await outbox.acknowledge(claim.lease,new Date(now.getTime()+1));assert.equal((await outbox.list("delivered")).some(x=>x.id===id),true);
 }finally{await pool.end();}
});
test("outbox claim fails closed when its fencing sequence is exhausted or missing", async () => {
 const statements: string[] = [];
 const client = {
  async query(sql: string) {
   statements.push(sql);
   if (sql.startsWith("SELECT * FROM aee_worker_outbox")) return { rows: [{ id: "event-1" }], rowCount: 1 };
   if (sql.startsWith("UPDATE aee_worker_outbox_sequence")) return { rows: [], rowCount: 0 };
   return { rows: [], rowCount: 0 };
  },
  release() {},
 };
 const outbox = createPostgresAeeOutbox({ async connect() { return client; } } as never);
 await assert.rejects(outbox.claim("dispatcher", new Date("2030-01-01T00:00:00Z")), /outbox_fencing_sequence_exhausted_or_missing/);
 assert.equal(statements.some((sql) => sql.startsWith("UPDATE aee_worker_outbox SET status='leased'")), false);
 assert.equal(statements.at(-1), "ROLLBACK");
});

test("PostgreSQL outbox reaper releases expired leases and dead-letters exhausted ones", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withOutbox(async (outbox) => {
    const now = new Date("2030-01-01T00:00:00Z");
    const retryableId = randomUUID();
    await outbox.publish({ id: retryableId, team: "security", topic: "task.completed", payload: {}, now });
    const [retryable] = await outbox.claim("dispatcher-reaper", now, 100);
    assert.ok(retryable);
    const reclaimedAt = new Date(now.getTime() + 101);
    assert.equal(await outbox.reapExpired(reclaimedAt), 1);
    assert.equal(await outbox.reapExpired(reclaimedAt), 0);
    const [reclaimed] = await outbox.claim("dispatcher-reaper-2", reclaimedAt, 100);
    assert.ok(reclaimed);
    assert.ok(reclaimed.lease.fencingToken > retryable.lease.fencingToken);

    const exhaustedId = randomUUID();
    await outbox.publish({ id: exhaustedId, team: "security", topic: "task.completed", payload: {}, now, maxAttempts: 1 });
    const [exhausted] = await outbox.claim("dispatcher-reaper", now, 100);
    assert.ok(exhausted);
    await outbox.retry(exhausted.lease, "final failure", new Date(now.getTime() + 1), 1_000);
    assert.equal((await outbox.list("dead_letter")).some(x => x.id === exhaustedId), true);
  });
});

test("outbox reaper terminally dead-letters an expired max-attempt lease without future scheduling", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
 await withOutbox(async (outbox) => {
  const now = new Date("2030-01-01T00:00:00Z");
  const id = randomUUID();
  await outbox.publish({ id, team: "security", topic: "task.completed", payload: {}, now, maxAttempts: 1 });
  const [claim] = await outbox.claim("dispatcher-expired-terminal", now, 100);
  assert.ok(claim);
  const expiredAt = new Date(now.getTime() + 101);
  assert.equal(await outbox.reapExpired(expiredAt), 1);
  const deadLetter = (await outbox.list("dead_letter")).find(x => x.id === id);
  assert.ok(deadLetter);
  assert.equal(deadLetter.attempts, 1);
  assert.equal(deadLetter.availableAt.getTime(), expiredAt.getTime());
  assert.equal(deadLetter.leaseOwner, null);
  assert.equal(deadLetter.leaseExpiresAt, null);
  assert.equal(deadLetter.fencingToken, null);
 });
});

test("outbox rejects stale acknowledge and renew after reclaim", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
  await withOutbox(async (outbox) => {
    const now = new Date("2030-01-01T00:00:00Z");
    const id = randomUUID();
    await outbox.publish({ id, team: "security", topic: "task.completed", payload: {}, now });
    const [oldClaim] = await outbox.claim("dispatcher-old", now, 100);
    assert.ok(oldClaim);
    const reclaimedAt = new Date(now.getTime() + 101);
    assert.equal(await outbox.reapExpired(reclaimedAt), 1);
    const [newClaim] = await outbox.claim("dispatcher-new", reclaimedAt, 1_000);
    assert.ok(newClaim);
    assert.ok(newClaim.lease.fencingToken > oldClaim.lease.fencingToken);

    await assert.rejects(
      outbox.acknowledge(oldClaim.lease, new Date(reclaimedAt.getTime() + 1)),
      /stale_or_invalid_outbox_lease/,
    );
    await assert.rejects(
      outbox.renewLease(oldClaim.lease, new Date(reclaimedAt.getTime() + 2), 1_000),
      /stale_or_invalid_outbox_lease/,
    );
    await outbox.acknowledge(newClaim.lease, new Date(reclaimedAt.getTime() + 3));
  });
});

test("outbox retries and dead-letters after the configured attempts",{skip:!enabled&&"isolated PostgreSQL is not configured"},async()=>{
 const pool=await createIsolatedPgPool(url);try{await migratePostgresPool(pool,loadCorePgMigrations());const outbox=createPostgresAeeOutbox(pool);
 const id=randomUUID(),now=new Date("2030-01-01T00:00:00Z");await outbox.publish({id,team:"reasoning",topic:"work.requested",payload:{},now,maxAttempts:1});
 const [claim]=await outbox.claim("dispatcher-b",now,1000);assert.ok(claim);await outbox.retry(claim.lease,"delivery failed",new Date(now.getTime()+1),0);
 const deadLetter = (await outbox.list("dead_letter")).find(x=>x.id===id);
 assert.ok(deadLetter);
 assert.equal(deadLetter.availableAt.getTime(), new Date(now.getTime()+1).getTime());
 }finally{await pool.end();}
});


test("outbox renews only the current live fenced lease", { skip: !enabled && "isolated PostgreSQL is not configured" }, async () => {
 const pool=await createIsolatedPgPool(url); try {
  await migratePostgresPool(pool,loadCorePgMigrations()); const outbox=createPostgresAeeOutbox(pool);
  const id=randomUUID(), now=new Date("2030-01-01T00:00:00Z");
  await outbox.publish({id,team:"security",topic:"task.completed",payload:{},now});
  const [claim]=await outbox.claim("dispatcher-renew",now,1000); assert.ok(claim);
  const renewed=await outbox.renewLease(claim.lease,new Date(now.getTime()+100),2000);
  assert.equal(renewed.fencingToken,claim.lease.fencingToken);
  assert.equal(renewed.expiresAt.getTime(),now.getTime()+2100);
  await assert.rejects(outbox.renewLease({...claim.lease, fencingToken:claim.lease.fencingToken+1},new Date(now.getTime()+101),2000),/stale_or_invalid_outbox_lease/);
  await outbox.acknowledge(renewed,new Date(now.getTime()+200));
 } finally { await pool.end(); }
});
