import { createHash } from "node:crypto";
import { z } from "zod";
import type { BridgeProtocolEnvelope } from "../types.ts";

const allowedTypes = ["worker.register","worker.heartbeat","worker.poll","job.accept","job.report","job.checkpoint","job.complete","job.fail"] as const;
export const envelopeSchema = z.object({
  protocol: z.literal("axyron.gpu-bridge.v1"),
  type: z.enum(allowedTypes),
  requestId: z.string().min(8).max(128),
  nonce: z.string().min(8).max(128),
  ts: z.string().datetime(),
  workerSessionId: z.string().min(8).max(128),
  jobId: z.string().min(1).max(128).optional(),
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

export function replayKey(env: BridgeProtocolEnvelope) {
  return createHash("sha256").update(`${env.workerSessionId}:${env.nonce}:${env.requestId}:${env.type}`).digest("hex");
}

export function assertAllowedWorkerAction(env: BridgeProtocolEnvelope) {
  // Workers may only perform safe, explicit actions. Never execute arbitrary commands from payload.
  if (!allowedTypes.includes(env.type as any)) throw new Error("action_not_allowed");
  if (env.type === "job.accept" || env.type === "job.complete" || env.type === "job.fail" || env.type === "job.checkpoint" || env.type === "job.report") {
    if (!env.jobId) throw new Error("job_id_required");
  }
}
