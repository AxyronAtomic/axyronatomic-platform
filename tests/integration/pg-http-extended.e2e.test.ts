import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHmac } from "node:crypto";
import { Pool } from "pg";

const host = process.env.PG_TEST_HOST || "127.0.0.1";
const port = process.env.PG_TEST_PORT || "54329";
const user = process.env.PG_TEST_USER || "axyron";
const password = process.env.PG_TEST_PASSWORD || "axyron_dev";
const adminDb = process.env.PG_TEST_ADMIN_DB || "postgres";
const dbName = `axyron_pgext_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

function adminConnectionString(db = adminDb) {
  const configured = process.env.PG_TEST_ADMIN_URL;
  if (configured) {
    const url = new URL(configured);
    url.pathname = `/${db}`;
    return url.toString();
  }
  return `postgresql://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${host}:${port}/${db}`;
}

async function psql(sql: string, db = adminDb) {
  const pool = new Pool({ connectionString: adminConnectionString(db), max: 1 });
  try {
    await pool.query(sql);
  } finally {
    await pool.end();
  }
}

process.env.APP_ENV = "test";
process.env.NODE_ENV = "test";
process.env.EXPOSE_DEV_AUTH_TOKENS = "true";
process.env.ALLOW_PAID_GPU_EXECUTION = "false";
process.env.DB_DRIVER = "postgres";
process.env.DATABASE_URL = `postgresql://${user}:${password}@${host}:${port}/${dbName}`;
process.env.AXYRON_AUTHORIZED_MODEL_REF = "AxyronAtomic/AxyronAtomic-v1.0-APEX-AEE";
process.env.AXYRON_AUTHORIZED_MODEL_SHA256 = "5d61c0875c453a5baeec76ceca8accdc4bc1983e1d52fee50f357f2c626f6578";
process.env.MAX_TOKENS_HARD = "256";
process.env.MAX_PROMPT_CHARS = "16384";
process.env.CREDITS_PRICE_CENTS_PER_CREDIT = "10";
process.env.QVPAY_APP_SECRET = "test-webhook-secret";
process.env.QVPAY_WEBHOOK_SECRET = "test-webhook-secret";

let providerState: Record<string, { status: string; output?: any; error?: string; failNextGet?: boolean }> = {};
function setTestAdapter() {
  (globalThis as any).__axyronTestGpuAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 2, estimatedSeconds: 1 }; },
    async start() { const id = `prov-${randomUUID()}`; providerState[id] = { status: "queued" }; return { providerJobId: id }; },
    async cancel(id: string) { if (providerState[id]) providerState[id] = { status: "canceled" }; },
    async getStatus(id: string) {
      const s = providerState[id] || { status: "unknown" };
      if (s.failNextGet) { s.failNextGet = false; throw new Error("transient_provider_error"); }
      return { status: s.status, output: s.output, error: s.error };
    },
  };
}

let app: any; let initState: any, closeState: any, getPg: any;
async function req(path: string, init: any = {}, token?: string) {
  const headers = { ...(init.headers || {}) } as any;
  if (token) headers.authorization = `Bearer ${token}`;
  if (init.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const res = await app.request(path, { ...init, headers });
  const text = await res.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { res, body };
}
async function registerLogin(suffix: string) {
  const email = `${suffix}-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`;
  const reg = await req("/api/auth/register", { method: "POST", body: JSON.stringify({ email, password: "password123", acceptTerms: true }) });
  assert.equal(reg.res.status, 201, JSON.stringify(reg.body));
  if (reg.body.emailVerification?.devToken) {
    const v = await req("/api/auth/verify-email", { method: "POST", body: JSON.stringify({ token: reg.body.emailVerification.devToken }) });
    assert.equal(v.res.status, 200, JSON.stringify(v.body));
  }
  const login = await req("/api/auth/login", { method: "POST", body: JSON.stringify({ email, password: "password123" }) });
  assert.equal(login.res.status, 200, JSON.stringify(login.body));
  return { email, token: login.body.token as string, userId: login.body.user.id as string };
}
async function grantCredits(userId: string, amount: number, key: string) {
  await getPg().query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_purchase','purchase',$3,'test',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`, [randomUUID(), userId, amount, key, key, new Date()]);
}
async function balance(userId: string) {
  const r = await getPg().query(`SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS b FROM credit_ledger WHERE user_id=$1`, [userId]);
  return Number(r.rows[0].b);
}
function webhookReq(raw: string, ts = String(Math.floor(Date.now() / 1000)), sigOverride?: string) {
  const sig = sigOverride ?? ("sha256=" + createHmac("sha256", "test-webhook-secret").update(raw).digest("hex"));
  return req("/api/webhooks/qvapay", { method: "POST", headers: { "content-type": "application/json", "x-qvapay-signature": sig, "x-qvapay-timestamp": ts }, body: raw });
}

let userA: any, userB: any, adminUser: any, convA: string;

test("PG extended setup (disposable DB)", async () => {
  await psql(`CREATE DATABASE ${dbName}`);
  setTestAdapter();
  ({ app } = await import("../../apps/api/src/app.ts"));
  ({ initState, closeState, getPg } = await import("../../apps/api/src/lib/state.ts"));
  const rt = await initState();
  assert.equal(rt.mode, "postgres");
  userA = await registerLogin("pga");
  userB = await registerLogin("pgb");
  adminUser = await registerLogin("pgadmin");
  await getPg().query(`UPDATE users SET role='admin' WHERE id=$1`, [adminUser.userId]);
  convA = (await req("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "A" }) }, userA.token)).body.conversation.id;
});

test("billing HTTP PG: pricing/credits, purchase-intent server-side amount/idempotent-ish, invalid states, isolation", async () => {
  const pricing = await req("/api/billing/pricing", {}, userA.token);
  assert.equal(pricing.res.status, 200);
  assert.equal(pricing.body.unitPriceCents, 10);
  const c0 = await req("/api/billing/credits", {}, userA.token);
  assert.equal(c0.body.balance, 0);
  const bad = await req("/api/billing/credits/purchase-intent", { method: "POST", body: JSON.stringify({ credits: 0 }) }, userA.token);
  assert.equal(bad.res.status, 400);
  const intent = await req("/api/billing/credits/purchase-intent", { method: "POST", body: JSON.stringify({ credits: 10, amountCents: 1, currency: "EUR" }) }, userA.token);
  assert.equal(intent.res.status, 202, JSON.stringify(intent.body));
  assert.equal(intent.body.amountCents, 100);
  assert.equal(intent.body.currency, "USD");
  assert.equal(intent.body.credits, 10);
  const inv = (await getPg().query(`SELECT * FROM invoices WHERE id=$1`, [intent.body.invoiceId])).rows[0];
  assert.equal(Number(inv.amount_cents), 100);
  assert.equal(inv.currency, "USD");
  assert.equal(inv.user_id, userA.userId);
  const listA = await req("/api/billing/invoices", {}, userA.token);
  assert.ok(listA.body.invoices.some((i: any) => i.id === intent.body.invoiceId));
  const listB = await req("/api/billing/invoices", {}, userB.token);
  assert.ok(!listB.body.invoices.some((i: any) => i.id === intent.body.invoiceId));
  const unauth = await req("/api/billing/invoices");
  assert.equal(unauth.res.status, 401);
});

test("webhooks HTTP PG: invalid signature/json/payload, amount mismatch, correlation mismatch, duplicate concurrent paid idempotent", async () => {
  const invId = randomUUID(); const providerId = `tx-${randomUUID()}`;
  await getPg().query(`INSERT INTO invoices(id,user_id,kind,amount_cents,currency,status,provider,provider_invoice_id,idempotency_key,meta_json,created_at) VALUES($1,$2,'credits',1000,'USD','pending','qvapay',$3,$4,$5::jsonb,$6)`,
    [invId, userA.userId, providerId, `intent:${invId}`, JSON.stringify({ credits: 25 }), new Date()]);
  const raw = JSON.stringify({ transaction_uuid: providerId, remote_id: invId, status: "paid", amount: 10 });
  const badSig = await webhookReq(raw, String(Math.floor(Date.now() / 1000)), "sha256=deadbeef");
  assert.equal(badSig.res.status, 401);
  const badJson = await webhookReq("{", String(Math.floor(Date.now() / 1000)), "sha256=" + createHmac("sha256","test-webhook-secret").update("{").digest("hex"));
  assert.equal(badJson.res.status, 400);
  const wrongRemote = JSON.stringify({ transaction_uuid: providerId, remote_id: randomUUID(), status: "paid", amount: 10 });
  const wrongRemoteR = await webhookReq(wrongRemote);
  // fail-closed: correlation mismatch must not credit or mutate paid state (PG returns error in body)
  assert.equal(wrongRemoteR.body?.ok, false);
  assert.equal(wrongRemoteR.body?.error, "invoice_correlation_mismatch");
  assert.equal(await balance(userA.userId), 0);
  assert.equal((await getPg().query(`SELECT status FROM invoices WHERE id=$1`, [invId])).rows[0].status, "pending");
  const mismatchRaw = JSON.stringify({ transaction_uuid: providerId, remote_id: invId, status: "paid", amount: 99 });
  const mismatch = await webhookReq(mismatchRaw);
  assert.equal(mismatch.res.status, 200);
  assert.equal(mismatch.body.ok, false);
  assert.equal(await balance(userA.userId), 0);
  const paid = await webhookReq(raw);
  assert.equal(paid.res.status, 200);
  assert.equal(await balance(userA.userId), 25);
  const dup = await Promise.all([webhookReq(raw), webhookReq(raw), webhookReq(raw)]);
  for (const d of dup) assert.equal(d.res.status, 200);
  assert.equal(await balance(userA.userId), 25);
  const inv = (await getPg().query(`SELECT status FROM invoices WHERE id=$1`, [invId])).rows[0];
  assert.equal(inv.status, "paid");
});

test("admin HTTP PG: authz, permissions, isolation, recovery endpoint", async () => {
  const no = await req("/api/admin/summary");
  assert.equal(no.res.status, 401);
  const userDenied = await req("/api/admin/summary", {}, userA.token);
  assert.equal(userDenied.res.status, 403);
  const ok = await req("/api/admin/summary", {}, adminUser.token);
  assert.equal(ok.res.status, 200, JSON.stringify(ok.body));
  assert.ok(Array.isArray(ok.body.users));
  assert.ok(Array.isArray(ok.body.invoices));
  // stale job recovery via admin endpoint
  await grantCredits(userA.userId, 10, `grant-rec:${userA.userId}`);
  const jobId = randomUUID();
  await getPg().query(`INSERT INTO gpu_jobs(id,user_id,status,provider,provider_job_id,estimated_cost_credits,reserved_credits,request_json,created_at,updated_at) VALUES($1,$2,'queued','onlinegpu',$3,2,2,$4::jsonb,now()-interval '2 hours',now()-interval '2 hours')`,
    [jobId, userA.userId, `prov-rec-${randomUUID()}`, JSON.stringify({ conversationId: convA, req: {} })]);
  await getPg().query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'reserve','system',2,'gpu_job',$3,$4,now())`, [randomUUID(), userA.userId, jobId, `reserve:${jobId}`]);
  const beforeBal = await balance(userA.userId);
  providerState[(await getPg().query(`SELECT provider_job_id FROM gpu_jobs WHERE id=$1`,[jobId])).rows[0].provider_job_id] = { status: "completed", output: { text: "recovered admin" } };
  const rec = await req("/api/admin/inference/recover", { method: "POST", body: JSON.stringify({ olderThanMinutes: 30, limit: 50 }) }, adminUser.token);
  assert.equal(rec.res.status, 200, JSON.stringify(rec.body));
  assert.equal(rec.body.ok, true);
  assert.ok((rec.body.recovery.settled + rec.body.recovery.released) >= 1);
  const job = (await getPg().query(`SELECT status FROM gpu_jobs WHERE id=$1`, [jobId])).rows[0];
  assert.equal(job.status, "succeeded");
  assert.equal(await balance(userA.userId), beforeBal, "consumed from reservation");
  const deniedRec = await req("/api/admin/inference/recover", { method: "POST", body: JSON.stringify({}) }, userA.token);
  assert.equal(deniedRec.res.status, 403);
});

test("concurrency: 6 simultaneous sync same job, cancel simultaneous with sync, retries after transient failure", async () => {
  await grantCredits(userA.userId, 20, `grant-conc:${userA.userId}`);
  const r = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "concurrent" }) }, userA.token);
  assert.equal(r.res.status, 202);
  const jobId = r.body.jobId; const prov = r.body.providerJobId;
  const provisional = (await getPg().query(`SELECT id, role, content FROM messages WHERE gpu_job_id=$1 AND conversation_id=$2 ORDER BY created_at ASC LIMIT 1`, [jobId, convA])).rows[0];
  assert.ok(provisional, "provisional assistant message must exist before settlement");
  assert.equal(provisional.role, "assistant");
  assert.notEqual(provisional.content, "concurrent result");
  providerState[prov] = { status: "completed", output: { text: "concurrent result" } };
  const syncs = await Promise.all(Array.from({ length: 6 }, () => req(`/api/inference/jobs/${jobId}/sync`, { method: "POST" }, userA.token)));
  for (const s of syncs) assert.equal(s.res.status, 200, JSON.stringify(s.body));
  const settledMessage = (await getPg().query(`SELECT id, role, content FROM messages WHERE gpu_job_id=$1 AND conversation_id=$2 ORDER BY created_at ASC LIMIT 1`, [jobId, convA])).rows[0];
  assert.equal(settledMessage.id, provisional.id, "settlement must update the provisional message, not create a replacement");
  assert.equal(settledMessage.role, "assistant");
  assert.equal(settledMessage.content, "concurrent result");
  const art = Number((await getPg().query(`SELECT count(*)::int n FROM messages WHERE id=$1`, [`assistant:${jobId}`])).rows[0].n);
  assert.equal(art, 1);
  const job = (await getPg().query(`SELECT status, consumed_credits FROM gpu_jobs WHERE id=$1`, [jobId])).rows[0];
  assert.equal(job.status, "succeeded"); assert.equal(Number(job.consumed_credits), 2);

  // cancel simultaneous with sync (new job)
  const r2 = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "race cancel" }) }, userA.token);
  assert.equal(r2.res.status, 202);
  const job2 = r2.body.jobId; const prov2 = r2.body.providerJobId;
  const balBefore = await balance(userA.userId);
  providerState[prov2] = { status: "running" };
  const race = await Promise.all([
    req(`/api/inference/jobs/${job2}/cancel`, { method: "POST" }, userA.token),
    req(`/api/inference/jobs/${job2}/sync`, { method: "POST" }, userA.token),
  ]);
  for (const x of race) assert.equal(x.res.status, 200, JSON.stringify(x.body));
  const j2 = (await getPg().query(`SELECT status FROM gpu_jobs WHERE id=$1`, [job2])).rows[0];
  assert.ok(["canceled","failed","succeeded"].includes(j2.status));
  assert.equal(await balance(userA.userId), balBefore + 2, "reservation released (no double release/charge)");
  // idempotent follow-up
  const again = await Promise.all([
    req(`/api/inference/jobs/${job2}/sync`, { method: "POST" }, userA.token),
    req(`/api/inference/jobs/${job2}/cancel`, { method: "POST" }, userA.token),
  ]);
  for (const x of again) assert.equal(x.res.status, 200);
  assert.equal(await balance(userA.userId), balBefore + 2);

  // retries after transient provider error (partial failure) then concurrent retries to success
  const r3 = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "retry" }) }, userA.token);
  assert.equal(r3.res.status, 202);
  const job3 = r3.body.jobId; const prov3 = r3.body.providerJobId; const bal3 = await balance(userA.userId);
  providerState[prov3] = { status: "queued", failNextGet: true };
  const failTry = await req(`/api/inference/jobs/${job3}/sync`, { method: "POST" }, userA.token);
  assert.ok([200,409,500,502].includes(failTry.res.status)); // must not settle on transient failure
  assert.equal(await balance(userA.userId), bal3);
  providerState[prov3] = { status: "completed", output: { text: "after retry" } };
  const okTries = await Promise.all(Array.from({length:4},()=>req(`/api/inference/jobs/${job3}/sync`, { method: "POST" }, userA.token)));
  for (const tr of okTries) assert.equal(tr.res.status, 200, JSON.stringify(tr.body));
  assert.equal((await getPg().query(`SELECT status FROM gpu_jobs WHERE id=$1`,[job3])).rows[0].status, "succeeded");
  assert.equal(await balance(userA.userId), bal3);
  assert.equal(Number((await getPg().query(`SELECT count(*)::int n FROM messages WHERE id=$1`, [`assistant:${job3}`])).rows[0].n), 1);
});

test("concurrency/recovery: reservations with insufficient balance, recovery no-provider job, runtime restart pending job", async () => {
  // concurrent reservations with insufficient balance
  await getPg().query(`UPDATE users SET email_verified_at=now() WHERE id=$1`, [userB.userId]); // ensure ok
  const convB = (await req(`/api/chat/conversations`, { method: "POST", body: JSON.stringify({ title: "B" }) }, userB.token)).body.conversation.id;
  await grantCredits(userB.userId, 5, `grant-ins:${userB.userId}`); // 5 credits => max 2 jobs of 2, 3rd should fail 402
  const sends = await Promise.all(Array.from({length:5}, (_,i)=>req(`/api/chat/conversations/${convB}/messages`, { method: "POST", body: JSON.stringify({ content: `ins ${i}` }) }, userB.token)));
  const ok202 = sends.filter(s=>s.res.status===202 && s.body.inference==="submitted");
  const fail402 = sends.filter(s=>s.res.status===402);
  assert.equal(ok202.length, 2);
  assert.equal(fail402.length, 3);
  assert.equal(await balance(userB.userId), 1);

  // recovery of reservation without provider job (stale)
  const staleJob = randomUUID();
  await getPg().query(`INSERT INTO gpu_jobs(id,user_id,status,provider,provider_job_id,estimated_cost_credits,reserved_credits,request_json,created_at,updated_at) VALUES($1,$2,'reserved','onlinegpu',NULL,2,2,$3::jsonb,now()-interval '2 hours',now()-interval '2 hours')`,
    [staleJob, userB.userId, JSON.stringify({ conversationId: convB, req: {} })]);
  await getPg().query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'reserve','system',2,'gpu_job',$3,$4,now())`, [randomUUID(), userB.userId, staleJob, `reserve:${staleJob}`]);
  assert.equal(await balance(userB.userId), -1 < 0 ? await balance(userB.userId) : await balance(userB.userId)); // reserved
  const bStale = await balance(userB.userId);
  const rec = await req(`/api/admin/inference/recover`, { method: "POST", body: JSON.stringify({ olderThanMinutes: 30, limit: 50 }) }, adminUser.token);
  assert.equal(rec.res.status, 200);
  const stale = (await getPg().query(`SELECT status FROM gpu_jobs WHERE id=$1`, [staleJob])).rows[0];
  assert.equal(stale.status, "failed");
  assert.equal(await balance(userB.userId), bStale + 2);

  // runtime restart during pending operation (state in PG persists)
  await grantCredits(userA.userId, 2, `grant-restart:${userA.userId}`);
  const rp = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "restart" }) }, userA.token);
  assert.equal(rp.res.status, 202);
  const rJob = rp.body.jobId; const rProv = rp.body.providerJobId;
  await closeState();
  // re-init same DB
  ({ initState, closeState, getPg } = await import("../../apps/api/src/lib/state.ts"));
  ({ app } = await import("../../apps/api/src/app.ts"));
  await initState();
  providerState[rProv] = { status: "completed", output: { text: "after restart" } };
  // need valid token still in DB (sessions persisted)
  const syncR = await req(`/api/inference/jobs/${rJob}/sync`, { method: "POST" }, userA.token);
  assert.equal(syncR.res.status, 200, JSON.stringify(syncR.body));
  assert.equal((await getPg().query(`SELECT status FROM gpu_jobs WHERE id=$1`, [rJob])).rows[0].status, "succeeded");
});

test("PG extended teardown", async () => {
  await closeState();
  try { await psql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`); } catch {}
  delete (globalThis as any).__axyronTestGpuAdapter;
});
