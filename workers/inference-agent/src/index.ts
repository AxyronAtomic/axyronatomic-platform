import { HttpWorkerClient } from "@axyron/gpu-bridge";
import { assertGeneratedModelIdentity, assertVerifiedRuntimeModel } from "./model-identity.ts";

type AuthorizedJob = {
  id: string;
  status: string;
  claimToken: string;
  request?: Record<string, unknown>;
  modelRef?: string;
  modelRevision?: string;
  modelSha256?: string;
  prompt?: string;
  maxTokens?: number;
  temperature?: number;
};

const baseUrl = mustEnv("GPU_BRIDGE_BASE_URL");
const workerSessionId = mustEnv("GPU_BRIDGE_WORKER_SESSION_ID");
const workerToken = mustEnv("GPU_BRIDGE_WORKER_TOKEN");
const runtimeUrl = normalizeRuntimeUrl(process.env.INFERENCE_RUNTIME_URL ?? "http://127.0.0.1:8090");
const runtimeToken = process.env.AXYRON_RUNTIME_BEARER_TOKEN?.trim() ?? "";
const pollIntervalMs = boundedInt(process.env.POLL_INTERVAL_MS, 1500, 250, 30000);
const heartbeatIntervalMs = boundedInt(process.env.HEARTBEAT_INTERVAL_MS, 5000, 1000, 30000);
const client = new HttpWorkerClient({ baseUrl, workerSessionId, workerToken, timeoutMs: 15000, retries: 2 });
let stopping = false;
let inferenceInProgress = false;

function normalizeRuntimeUrl(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("inference_runtime_url_invalid");
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("inference_runtime_url_must_not_contain_credentials_query_or_fragment");
  }
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
    throw new Error("inference_runtime_url_requires_https_except_loopback");
  }
  return parsed.toString().replace(/\/$/, "");
}
function mustEnv(name: string): string { const value = process.env[name]?.trim(); if (!value) throw new Error(`missing_${name.toLowerCase()}`); return value; }
function boundedInt(value: string | undefined, fallback: number, min: number, max: number): number { const parsed = Number(value); if (!Number.isSafeInteger(parsed)) return fallback; return Math.min(max, Math.max(min, parsed)); }
async function runtime(path: string, init: RequestInit = {}, timeoutMs = 30000): Promise<any> {
  const response = await fetch(`${runtimeUrl.replace(/\/$/, "")}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(runtimeToken ? { authorization: `Bearer ${runtimeToken}` } : {}),
      ...(init.headers ?? {}),
    },
    redirect: "error",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(body?.detail ?? `runtime_http_${response.status}`));
  return body;
}
async function inferenceApi(path: string, body?: unknown): Promise<any> {
  const response = await fetch(`${baseUrl.replace(/\/$/, "")}${path}`, {
    method: body === undefined ? "POST" : "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${workerToken}`, "x-worker-session-id": workerSessionId },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(String(result?.error ?? `inference_api_http_${response.status}`));
  return result;
}
// Runtime readiness is retried without dropping the independent worker heartbeat.
async function ensureRuntimeReady(expected: Record<string, unknown>): Promise<any> {
  if (runtimeToken.length < 32) throw new Error("missing_or_weak_axyron_runtime_bearer_token");
  for (let attempt = 0; attempt < 120; attempt++) {
    const ready = await runtime("/ready");
    if (ready?.ready) {
      const model = ready.model ?? {};
      assertVerifiedRuntimeModel(expected, model);
      return ready;
    }
    if (ready?.error !== "model_loading") {
      throw new Error(String(ready?.error ?? "inference_runtime_not_ready"));
    }
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
  throw new Error("inference_runtime_model_load_timeout");
}
async function processJob(job: AuthorizedJob): Promise<void> {
  inferenceInProgress = true;
  try {
    const prompt = typeof job.prompt === "string" ? job.prompt : String((job.request as any)?.req?.prompt ?? "");
    if (!prompt.trim()) throw new Error("inference_prompt_missing");
    const ready = await ensureRuntimeReady({ modelRef: job.modelRef, modelRevision: job.modelRevision, modelSha256: job.modelSha256 });
    const runtimeModel = ready.model ?? {};
    const maxTokens = boundedInt(String(job.maxTokens ?? 128), 128, 1, 256);
    const rawTemperature = Number(job.temperature ?? 0.7);
    if (!Number.isFinite(rawTemperature) || rawTemperature <= 0 || rawTemperature > 2) {
      throw new Error("inference_temperature_must_be_greater_than_zero_and_at_most_two");
    }
    const temperature = rawTemperature;
    const result = await runtime("/generate", {
      method: "POST",
      body: JSON.stringify({ request_id: job.id, prompt, max_tokens: maxTokens, temperature }),
    }, 600000);
    if (typeof result?.text !== "string" || !result.text.trim()) throw new Error("inference_runtime_invalid_result");

    assertGeneratedModelIdentity(runtimeModel, result);

    await inferenceApi("/api/gpu-bridge/worker/inference/report", {
      jobId: job.id,
      claimToken: job.claimToken,
      type: "complete",
      result: {
        text: result.text,
        modelRef: runtimeModel.ref,
        modelSha256: runtimeModel.sha256,
        revision: runtimeModel.revision,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      await inferenceApi("/api/gpu-bridge/worker/inference/report", { jobId: job.id, claimToken: job.claimToken, type: "fail", error: message.slice(0, 500) });
    } catch (reportError) {
      console.error(JSON.stringify({ level: "error", event: "inference_agent_report_failed", jobId: job.id, error: String(reportError).slice(0, 300) }));
    }
  } finally {
    inferenceInProgress = false;
  }
}
async function heartbeatLoop() {
  while (!stopping) {
    try {
      const result = await client.heartbeat({ agent: "axyron-inference-agent", runtimeUrl, inferenceInProgress });
      if (result?.ok === false) throw new Error(String(result.error ?? "heartbeat_rejected"));
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", event: "inference_agent_heartbeat_failed", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));
    }
    await new Promise(resolve => setTimeout(resolve, heartbeatIntervalMs));
  }
}
async function main() {
  console.log(JSON.stringify({ event: "inference_agent_started", workerSessionId, runtimeUrl, heartbeatIntervalMs }));
  // Keep the worker lease alive while a long GPU generation is running. Polling
  // remains serial so this process never claims a second job concurrently.
  void heartbeatLoop();
  while (!stopping) {
    try {
      const polled = await inferenceApi("/api/gpu-bridge/worker/inference/poll");
      if (polled.ok && polled.authorizedJob) await processJob(polled.authorizedJob as AuthorizedJob);
    } catch (error) {
      console.error(JSON.stringify({ level: "warn", event: "inference_agent_cycle_failed", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));
    }
    await new Promise(resolve => setTimeout(resolve, pollIntervalMs));
  }
}
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });
void main().catch(error => { console.error(JSON.stringify({ level: "error", event: "inference_agent_fatal", error: String(error).slice(0, 500) })); process.exitCode = 1; });
