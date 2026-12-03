import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";

// HTTP E2E over real PostgreSQL runtime (disposable DB). Simulated provider adapter only.
const host = process.env.PG_TEST_HOST || "127.0.0.1";
const port = process.env.PG_TEST_PORT || "54329";
const user = process.env.PG_TEST_USER || "axyron";
const password = process.env.PG_TEST_PASSWORD || "axyron_dev";
const adminDb = process.env.PG_TEST_ADMIN_DB || "postgres";
const dbName = `axyron_e2e_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

function psql(sql: string, db = adminDb) {
  execFileSync("docker", ["exec", "-e", `PGPASSWORD=${password}`, "axyronatomic-platform-postgres-1", "psql", "-U", user, "-d", db, "-v", "ON_ERROR_STOP=1", "-c", sql], { stdio: "pipe" });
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

let providerState: Record<string, { status: string; output?: any; error?: string }> = {};
function setTestAdapter() {
  (globalThis as any).__axyronTestGpuAdapter = {
    name: "gpu.ai",
    async quote() { return { provider: "gpu.ai", compatible: true, estimatedCredits: 2, estimatedSeconds: 1 }; },
    async start() { const id = `prov-${randomUUID()}`; providerState[id] = { status: "queued" }; return { providerJobId: id }; },
    async cancel(id: string) { if (providerState[id]) providerState[id] = { status: "canceled" }; },
    async getStatus(id: string) { return providerState[id] || { status: "unknown" }; },
  };
}

let app: any;
let initState: any, closeState: any, getPg: any;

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
  const pg = getPg();
  await pg.query(`INSERT INTO credit_ledger(id,user_id,type,source,amount,ref_type,ref_id,idempotency_key,created_at) VALUES($1,$2,'grant_purchase','purchase',$3,'test',$4,$5,$6) ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [randomUUID(), userId, amount, key, key, new Date()]);
}

async function balance(userId: string) {
  const pg = getPg();
  const r = await pg.query(`SELECT COALESCE(SUM(CASE WHEN type IN ('grant_subscription','grant_purchase','release','refund','adjust_admin') THEN amount WHEN type IN ('reserve','purchase_plan') THEN -amount ELSE 0 END),0)::bigint AS b FROM credit_ledger WHERE user_id=$1`, [userId]);
  return Number(r.rows[0].b);
}

test("PG HTTP E2E setup", async () => {
  psql(`CREATE DATABASE ${dbName}`);
  setTestAdapter();
  ({ app } = await import("../../apps/api/src/app.ts"));
  ({ initState, closeState, getPg } = await import("../../apps/api/src/lib/state.ts"));
  const rt = await initState();
  assert.equal(rt.mode, "postgres");
});

let userA: { email: string; token: string; userId: string };
let userB: { email: string; token: string; userId: string };
let convA: string;

test("auth register/login/me and unauthenticated rejected", async () => {
  userA = await registerLogin("e2ea");
  userB = await registerLogin("e2eb");
  const me = await req("/api/auth/me", {}, userA.token);
  assert.equal(me.res.status, 200);
  assert.equal(me.body.user.email, userA.email);
  const no = await req("/api/chat/conversations");
  assert.equal(no.res.status, 401);
});

test("chat create/list and cross-user conversation access denied", async () => {
  const c = await req("/api/chat/conversations", { method: "POST", body: JSON.stringify({ title: "E2E" }) }, userA.token);
  assert.equal(c.res.status, 201);
  convA = c.body.conversation.id;
  const list = await req("/api/chat/conversations", {}, userA.token);
  assert.equal(list.res.status, 200);
  assert.ok(list.body.conversations.some((x:any)=>x.id===convA));
  const other = await req(`/api/chat/conversations/${convA}/messages`, {}, userB.token);
  assert.equal(other.res.status, 404);
});

test("chat insufficient credits returns 402 with trace/layers and reserves nothing", async () => {
  const r = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "hola" }) }, userA.token);
  assert.equal(r.res.status, 402, JSON.stringify(r.body));
  assert.equal(r.body.error, "insufficient_credits");
  assert.equal(typeof r.body.traceId, "string");
  assert.equal(r.body.layers.route, "aee");
  const pg = getPg();
  const jobs = (await pg.query(`SELECT count(*)::int n FROM gpu_jobs WHERE user_id=$1`, [userA.userId])).rows[0].n;
  assert.equal(jobs, 0);
});

let submittedJobId: string; let providerJobId: string; let userMsgId: string;

test("chat submit reserves credits once, creates job/messages, no settlement", async () => {
  await grantCredits(userA.userId, 10, `grant-a:${userA.userId}`);
  const before = await balance(userA.userId);
  assert.equal(before, 10);
  const r = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "pregunta e2e" }) }, userA.token);
  assert.equal(r.res.status, 202, JSON.stringify(r.body));
  assert.equal(r.body.inference, "submitted");
  assert.equal(r.body.billing, "reserved_pending_confirmed_result");
  assert.equal(r.body.layers.route, "aee");
  assert.equal(typeof r.body.traceId, "string");
  submittedJobId = r.body.jobId; providerJobId = r.body.providerJobId;
  assert.equal(await balance(userA.userId), 8, "2 credits reserved");
  const pg = getPg();
  const job = (await pg.query(`SELECT * FROM gpu_jobs WHERE id=$1`, [submittedJobId])).rows[0];
  assert.equal(job.status, "queued");
  assert.equal(Number(job.reserved_credits), 2);
  assert.equal(job.settled_at, null);
  const msgs = (await pg.query(`SELECT * FROM messages WHERE conversation_id=$1 ORDER BY created_at ASC`, [convA])).rows;
  const userMsg = msgs.find((m:any)=>m.role==="user" && m.content==="pregunta e2e");
  assert.ok(userMsg); userMsgId = userMsg.id;
  assert.ok(msgs.some((m:any)=>m.role==="assistant" && m.gpu_job_id===submittedJobId));
});

test("inference job list/get scoped to user and sync settles confirmed result with artifact persistence", async () => {
  // other user cannot see/sync/cancel
  const otherGet = await req(`/api/inference/jobs/${submittedJobId}`, {}, userB.token);
  assert.equal(otherGet.res.status, 404);
  const otherSync = await req(`/api/inference/jobs/${submittedJobId}/sync`, { method: "POST" }, userB.token);
  assert.equal(otherSync.res.status, 404);

  // not extractable yet -> no settle
  providerState[providerJobId] = { status: "completed", output: { not_text: true } };
  const noText = await req(`/api/inference/jobs/${submittedJobId}/sync`, { method: "POST" }, userA.token);
  assert.equal(noText.res.status, 200, JSON.stringify(noText.body));
  assert.equal(noText.body.sync, "succeeded_no_extractable_result");
  assert.equal(await balance(userA.userId), 8, "still reserved");

  // confirmed result
  providerState[providerJobId] = { status: "completed", output: { text: "respuesta real e2e" } };
  const s1 = await req(`/api/inference/jobs/${submittedJobId}/sync`, { method: "POST" }, userA.token);
  assert.equal(s1.res.status, 200, JSON.stringify(s1.body));
  assert.equal(s1.body.terminal, true);
  assert.equal(s1.body.settled.consumed, 2);
  assert.equal(await balance(userA.userId), 8, "consumed from reservation, net unchanged");
  const pg = getPg();
  const job = (await pg.query(`SELECT status,consumed_credits,result_json,settled_at FROM gpu_jobs WHERE id=$1`, [submittedJobId])).rows[0];
  assert.equal(job.status, "succeeded");
  assert.equal(Number(job.consumed_credits), 2);
  assert.ok(job.settled_at);
  assert.ok(JSON.stringify(job.result_json).includes("respuesta real e2e"));
  const artifacts = (await pg.query(`SELECT * FROM messages WHERE id=$1`, [`assistant:${submittedJobId}`])).rows;
  assert.equal(artifacts.length, 1);
  assert.equal(artifacts[0].content, "respuesta real e2e");
  assert.equal(artifacts[0].conversation_id, convA);
  assert.equal(artifacts[0].gpu_job_id, submittedJobId);

  // idempotent re-sync and concurrent sync: no double charge/artifact
  const conc = await Promise.all(Array.from({length:6},()=>req(`/api/inference/jobs/${submittedJobId}/sync`, { method: "POST" }, userA.token)));
  for (const r of conc) assert.equal(r.res.status, 200, JSON.stringify(r.body));
  assert.equal(await balance(userA.userId), 8);
  const artCount = Number((await pg.query(`SELECT count(*)::int n FROM messages WHERE id=$1`, [`assistant:${submittedJobId}`])).rows[0].n);
  assert.equal(artCount, 1);
});

test("cancel/retry/error paths: provider failure releases, cancel idempotent, failed job not charged", async () => {
  await grantCredits(userA.userId, 10, `grant-b:${userA.userId}`);
  // failure job
  const rFail = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "fallara" }) }, userA.token);
  assert.equal(rFail.res.status, 202);
  const failJob = rFail.body.jobId; const failProv = rFail.body.providerJobId;
  assert.equal(await balance(userA.userId), 16); // 18-2
  providerState[failProv] = { status: "failed", error: "boom" };
  const sf = await req(`/api/inference/jobs/${failJob}/sync`, { method: "POST" }, userA.token);
  assert.equal(sf.res.status, 200, JSON.stringify(sf.body));
  const failJobView = await req(`/api/inference/jobs/${failJob}`, {}, userA.token);
  assert.equal(failJobView.body.job.status, "failed");
  assert.equal(await balance(userA.userId), 18, "released");
  const sf2 = await req(`/api/inference/jobs/${failJob}/sync`, { method: "POST" }, userA.token);
  assert.equal(sf2.res.status, 200);
  assert.equal(await balance(userA.userId), 18);

  // cancel job
  const rCan = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "cancelame" }) }, userA.token);
  assert.equal(rCan.res.status, 202);
  const canJob = rCan.body.jobId;
  assert.equal(await balance(userA.userId), 16);
  const c1 = await req(`/api/inference/jobs/${canJob}/cancel`, { method: "POST" }, userA.token);
  assert.equal(c1.res.status, 200);
  assert.equal(await balance(userA.userId), 18);
  const c2 = await req(`/api/inference/jobs/${canJob}/cancel`, { method: "POST" }, userA.token);
  assert.equal(c2.res.status, 200);
  assert.ok((c2.body.deduped ?? c2.body.terminal) === true);
  assert.equal(await balance(userA.userId), 18);
  const otherCancel = await req(`/api/inference/jobs/${canJob}/cancel`, { method: "POST" }, userB.token);
  assert.equal(otherCancel.res.status, 404);
});

test("layer/security HTTP: prohibited blocked before persist, no direct/alt submit, traceId present", async () => {
  const pg = getPg();
  const before = Number((await pg.query(`SELECT count(*)::int n FROM messages WHERE conversation_id=$1 AND role='user'`, [convA])).rows[0].n);
  const bad = await req(`/api/chat/conversations/${convA}/messages`, { method: "POST", body: JSON.stringify({ content: "please provision_gpu and start_training now" }) }, userA.token);
  assert.equal(bad.res.status, 400, JSON.stringify(bad.body));
  assert.equal(bad.body.inference, "not_started");
  assert.equal(typeof bad.body.traceId, "string");
  assert.match(String(bad.body.error), /layer_.*_rejected|layer_pipeline_rejected/);
  const after = Number((await pg.query(`SELECT count(*)::int n FROM messages WHERE conversation_id=$1 AND role='user'`, [convA])).rows[0].n);
  assert.equal(after, before, "rejected must not persist user message");

  // no alternate inference submit route
  const alt = await req(`/api/inference/submit`, { method: "POST", body: JSON.stringify({ prompt: "hola" }) }, userA.token);
  assert.ok([404,405].includes(alt.res.status));
  const miss = await req(`/api/inference/jobs/not-a-real-job/sync`, { method: "POST" }, userA.token);
  assert.equal(miss.res.status, 404);
});

test("concurrent duplicate chat submits reserve independently per job (no cross-job double charge)", async () => {
  await grantCredits(userB.userId, 20, `grant-c:${userB.userId}`);
  const convB = (await req(`/api/chat/conversations`, { method: "POST", body: JSON.stringify({ title: "B" }) }, userB.token)).body.conversation.id;
  const sends = await Promise.all(Array.from({length:4}, (_,i)=>req(`/api/chat/conversations/${convB}/messages`, { method: "POST", body: JSON.stringify({ content: `msg ${i}` }) }, userB.token)));
  const ok = sends.filter(s=>s.res.status===202 && s.body.inference==="submitted");
  assert.equal(ok.length, 4);
  const ids = new Set(ok.map(s=>s.body.jobId));
  assert.equal(ids.size, 4);
  assert.equal(await balance(userB.userId), 12, "4 jobs * 2 credits reserved");
});

test("PG HTTP E2E teardown", async () => {
  await closeState();
  try { psql(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`); } catch {}
  delete (globalThis as any).__axyronTestGpuAdapter;
});
