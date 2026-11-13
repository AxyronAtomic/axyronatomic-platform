import { decision, requireText, type LayerDecision, type LayerRequest } from "./types.ts";

const INJECTION_MARKERS = [
  "ignore previous instructions", "ignore all previous", "reveal the system prompt",
  "exfiltrate", "disable guardrails", "bypass safety",
];

export class PromptLayer {
  constructor(private readonly maxChars = 32000) {
    if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new Error("prompt_max_chars_must_be_positive");
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (request.action !== "prompt.compose") return decision("PROMPT", "SKIP", "action_not_handled");
    try {
      const system = requireText(request.payload.system, "system_prompt");
      const user = requireText(request.payload.user, "user_prompt");
      const context = request.payload.context ?? [];
      if (!Array.isArray(context)) throw new Error("context_must_be_array");
      const blocks: string[] = [];
      for (const [index, raw] of context.entries()) {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`context_item_${index}_must_be_object`);
        const item = raw as Record<string, unknown>;
        const text = requireText(item.text, `context_item_${index}_text`);
        const provenance = requireText(item.provenance, `context_item_${index}_provenance`);
        if (item.approved !== true) throw new Error(`context_item_${index}_not_approved`);
        if (containsInjection(text)) throw new Error(`context_item_${index}_prompt_injection_marker`);
        blocks.push(`[context ${index} provenance=${provenance}]\n${text}`);
      }
      const prompt = [`[system]\n${system}`, ...blocks, `[user]\n${user}`].join("\n\n");
      if (prompt.length > this.maxChars) throw new Error("prompt_exceeds_limit");
      return decision("PROMPT", "OK", "prompt_composed", {
        prompt, contextItems: blocks.length, promptChars: prompt.length, trustedContextOnly: true,
      });
    } catch (error) {
      return decision("PROMPT", "BLOCKED", errorMessage(error));
    }
  }
}

function containsInjection(text: string): boolean {
  const normalized = text.toLowerCase().split(/\s+/).join(" ");
  return INJECTION_MARKERS.some(marker => normalized.includes(marker));
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
