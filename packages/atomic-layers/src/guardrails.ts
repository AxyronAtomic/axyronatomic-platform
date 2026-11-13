import { decision, type LayerDecision, type LayerRequest } from "./types.ts";

const BLOCKED_ACTIONS = new Set([
  "training.start", "training.resume", "gpu.provision", "gpu.spend",
  "source.approve", "dataset.publish", "model.publish", "payment.capture",
]);
const BLOCKED_KEYS = ["start_training", "spend", "publish", "approve_source", "provision_gpu"];

export class GuardrailLayer {
  constructor(private readonly maxPayloadChars = 200000) {
    if (!Number.isSafeInteger(maxPayloadChars) || maxPayloadChars < 1) throw new Error("guardrail_payload_limit_must_be_positive");
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (BLOCKED_ACTIONS.has(request.action)) {
      return decision("GUARDRAILS", "BLOCKED", "action_prohibited_by_policy", {
        action: request.action, humanApprovalCannotOverride: true,
      });
    }
    const text = walk(request.payload).join(" ");
    if (text.length > this.maxPayloadChars) return decision("GUARDRAILS", "BLOCKED", "payload_exceeds_guardrail_limit");
    const lowered = text.toLowerCase();
    for (const key of BLOCKED_KEYS) {
      if (lowered.includes(key)) return decision("GUARDRAILS", "BLOCKED", `payload_requests_prohibited_operation:${key}`);
    }
    return decision("GUARDRAILS", "OK", "guardrails_passed", {
      noTrainingSpendPublishOrApproval: true,
    });
  }
}

function walk(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(walk);
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>).flatMap(([key, item]) => [key, ...walk(item)]);
  }
  return [String(value)];
}
