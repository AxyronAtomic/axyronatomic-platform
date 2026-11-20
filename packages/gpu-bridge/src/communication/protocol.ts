import { z } from "zod/v3";
import type { BridgeProtocolEnvelope } from "../types.ts";
import { canonicalize } from "./canonical.ts";
import { sha256HexPortable } from "./hash.ts";

/** Single source of truth for worker protocol message types. */
export const BRIDGE_PROTOCOL = "axyron.gpu-bridge.v1" as const;
export const WORKER_MESSAGE_TYPES = [
  "worker.register", "worker.heartbeat", "worker.poll",
  "job.accept", "job.report", "job.checkpoint", "job.complete", "job.fail", "job.cancel",
] as const;
export type WorkerMessageType = typeof WORKER_MESSAGE_TYPES[number];

export const WORKER_ACTIONS = ["register","heartbeat","poll","accept","report","checkpoint","complete","fail","cancel"] as const;
export type WorkerAction = typeof WORKER_ACTIONS[number];
export const KNOWN_JOB_AUTH_ACTIONS = new Set<WorkerAction>(["poll","heartbeat","report","checkpoint","complete","fail","cancel","accept"]);

const idSchema = z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/);
export const envelopeSchema = z.object({
  protocol: z.literal(BRIDGE_PROTOCOL),
  type: z.enum(WORKER_MESSAGE_TYPES),
  requestId: idSchema,
  nonce: idSchema,
  ts: z.string().datetime({ offset: true }).or(z.string().datetime()),
  workerSessionId: idSchema,
  jobId: idSchema.optional(),
  payload: z.unknown(),
});

export function parseEnvelope(input: unknown): BridgeProtocolEnvelope {
  const parsed = envelopeSchema.parse(input);
  return parsed as BridgeProtocolEnvelope;
}

export function validateEnvelopeFreshness(env: BridgeProtocolEnvelope, now = Date.now(), skewMs = 5 * 60_000) {
  const t = Date.parse(env.ts);
  if (Number.isNaN(t)) throw new Error("invalid_timestamp");
  if (Math.abs(now - t) > skewMs) throw new Error("stale_or_future_timestamp");
}

export async function payloadHash(payload: unknown) {
  return sha256HexPortable(canonicalize(payload ?? null));
}

export async function replayKey(env: BridgeProtocolEnvelope) {
  return sha256HexPortable(`${env.workerSessionId}:${env.nonce}:${env.requestId}:${env.type}:${await payloadHash(env.payload)}`);
}

export function actionForMessageType(type: WorkerMessageType): WorkerAction {
  if (type.startsWith("worker.")) return type.replace("worker.", "") as WorkerAction;
  const a = type.replace("job.", "") as WorkerAction;
  return a === "accept" ? "report" : a;
}

export function assertAllowedWorkerAction(env: BridgeProtocolEnvelope) {
  if (!WORKER_MESSAGE_TYPES.includes(env.type as WorkerMessageType)) throw new Error("action_not_allowed");
  const jobTypes: WorkerMessageType[] = ["job.accept","job.report","job.checkpoint","job.complete","job.fail","job.cancel"];
  if (jobTypes.includes(env.type as WorkerMessageType) && !env.jobId) throw new Error("job_id_required");
  if (env.type.startsWith("worker.") && env.jobId && env.type !== "worker.heartbeat") throw new Error("invalid_job_context");
}

export function sanitizeBaseUrl(baseUrl: string, allowInsecureLocalhost = false) {
  let u: URL;
  try { u = new URL(baseUrl); } catch { throw new Error("invalid_base_url"); }
  const isLocal = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "::1";
  if (u.protocol === "https:") return u.origin;
  if (u.protocol === "http:" && allowInsecureLocalhost && isLocal) return u.origin;
  throw new Error("insecure_base_url_requires_https");
}

export function validateAllowedActions(actions: unknown): string[] {
  if (!Array.isArray(actions) || actions.length < 1) throw new Error("invalid_actions");
  const seen = new Set<string>();
  for (const a of actions) {
    if (typeof a !== "string" || !KNOWN_JOB_AUTH_ACTIONS.has(a as WorkerAction)) throw new Error("unknown_or_unsafe_action");
    if (seen.has(a)) throw new Error("duplicate_action");
    seen.add(a);
  }
  return [...seen];
}

export type BridgeErrorCode = "unauthorized"|"forbidden"|"not_found"|"expired"|"replay"|"idempotency_conflict"|"validation"|"conflict"|"gone";
export function httpStatusForBridgeError(code: BridgeErrorCode) {
  return ({ unauthorized: 401, forbidden: 403, not_found: 404, expired: 410, replay: 409, idempotency_conflict: 409, validation: 400, conflict: 409, gone: 410 } as const)[code];
}
