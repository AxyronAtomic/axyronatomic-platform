import { randomUUID } from "node:crypto";
import { HttpWorkerClient } from "@axyron/gpu-bridge";

type AuthorizedJob = { authorizationId: string; job: { id: string; status: string; config: Record<string, unknown>; metrics?: Record<string, unknown>; experimentId?: string } };

const baseUrl = mustEnv("GPU_BRIDGE_BASE_URL");
const workerSessionId = mustEnv("GPU_BRIDGE_WORKER_SESSION_ID");
const workerToken = mustEnv("GPU_BRIDGE_WORKER_TOKEN");
const runtimeUrl = process.env.INFERENCE_RUNTIME_URL ?? "http://127.0.0.1:8090";
const pollIntervalMs = boundedInt(process.env.POLL_INTERVAL_MS, 1500, 250, 30000);
const client = new HttpWorkerClient({ baseUrl, workerSessionId, workerToken, timeoutMs: 15000, maxRetries: 2 });
let stopping = false;

function mustEnv(name: string): string { const value = process.env[name]?.trim(); if (!value) throw new Error(`missing_${name.toLowerCase()}`); return value; }
function boundedInt(value: string | undefined, fallback: number, min: number, max: number): number { const parsed = Number(value); if (!Number.isSafeInteger(parsed)) return fallback; return Math.min(max, Math.max(min, parsed)); }
function envelope(type: string, jobId: string, payload: unknown) { return { protocol: "axyron.gpu-bridge.v1", type, requestId: randomUUID(), nonce: randomUUID(), ts: new Date().toISOString(), workerSessionId, jobId, payload }; }
async function runtime(path: string, init: RequestInit = {}): Promise<any> { const response = await fetch(`${runtimeUrl.replace(/\\/$/, "")}${path}`, { ...init, headers: { "content-type": "application/json", ...(init.headers ?? {}) }, signal: AbortSignal.timeout(30000) }); const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(String(body?.detail ?? `runtime_http_${response.status}`)); return body; }
function promptFromConfig(config: Record<string, unknown>): string { const candidate = config.prompt ?? config.input ?? config.text; if (typeof candidate !== "string" || candidate.trim().length === 0) throw new Error("inference_prompt_missing"); return candidate; }
async function ensureRuntimeReady(expected?: Record<string, unknown>): Promise<any> {\n  const ready = await runtime("/ready");\n  if (!ready?.ready) throw new Error("inference_runtime_not_ready");\n  const model = ready.model ?? {};\n  if (expected?.modelRef && model.ref !== expected.modelRef) throw new Error("runtime_model_ref_mismatch");\n  if (expected?.modelRevision && model.revision !== expected.modelRevision) throw new Error("runtime_model_revision_mismatch");\n  if (expected?.modelSha256 && model.sha256 !== expected.modelSha256) throw new Error("runtime_model_sha256_mismatch");\n  return ready;\n}\n\nasync function processJob(authorized: AuthorizedJob): Promise<void> {
  const job = authorized.job;
  const accepted = await client.reportEnvelope(envelope("job.accept", job.id, { stage: "inference_runtime_starting" }), `accept:${job.id}`);
  if (!accepted.ok) throw new Error(String(accepted.error ?? "job_accept_failed"));
  try {
    const config = job.config ?? {};
    const prompt = promptFromConfig(config);\n    await ensureRuntimeReady({\n      modelRef: config.modelRef ?? config.model_ref,\n      modelRevision: config.modelRevision ?? config.model_revision,\n      modelSha256: config.modelSha256 ?? config.model_sha256,\n    });
    const maxTokens = boundedInt(String(config.maxTokens ?? config.max_tokens ?? 256), 256, 1, 2048);
    const temperature = Number(config.temperature ?? 0.7);
    await client.reportEnvelope(envelope("job.report", job.id, { stage: "inference_runtime_running", startedAt: new Date().toISOString() }), `report-start:${job.id}`);
    const result = await runtime("/generate", { method: "POST", body: JSON.stringify({ prompt, max_tokens: maxTokens, temperature }) });
    if (typeof result?.text !== "string") throw new Error("inference_runtime_invalid_result");
    const completed = await client.reportEnvelope(envelope("job.complete", job.id, { stage: "inference_completed", text: result.text, modelRef: result.model_ref, revision: result.revision, finishedAt: new Date().toISOString() }), `complete:${job.id}`);
    if (!completed.ok) throw new Error(String(completed.error ?? "job_complete_report_failed"));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await client.reportEnvelope(envelope("job.fail", job.id, { stage: "inference_failed", error: message.slice(0, 500), finishedAt: new Date().toISOString() }), `fail:${job.id}`);
  }
}
async function main() {
  console.log(JSON.stringify({ event: "inference_agent_started", workerSessionId, runtimeUrl }));
  while (!stopping) {
    try { await client.heartbeat({ agent: "axyron-inference-agent", runtimeUrl }); const polled = await client.poll(); if (polled.ok && polled.authorizedJob) await processJob(polled.authorizedJob as AuthorizedJob); }
    catch (error) { console.error(JSON.stringify({ level: "warn", event: "inference_agent_cycle_failed", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) })); }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }
}
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
void main().catch(error => { console.error(JSON.stringify({ level: "error", event: "inference_agent_fatal", error: String(error).slice(0, 500) })); process.exitCode = 1; });