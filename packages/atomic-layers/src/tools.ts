import { decision, requireText, type LayerDecision, type LayerRequest } from "./types.ts";

const FORBIDDEN_SIDE_EFFECTS = new Set(["training", "gpu_spend", "publish", "source_approval", "payment"]);

export interface ToolSpec {
  name: string;
  handler: (args: Record<string, unknown>) => unknown;
  sideEffect?: string;
  requiresApproval?: boolean;
  allowedRoles?: readonly string[];
}

export class ToolLayer {
  private readonly tools = new Map<string, ToolSpec>();

  register(spec: ToolSpec): void {
    const sideEffect = spec.sideEffect ?? "none";
    if (!spec.name || this.tools.has(spec.name)) throw new Error("tool_name_invalid_or_duplicate");
    if (FORBIDDEN_SIDE_EFFECTS.has(sideEffect)) throw new Error(`tool_side_effect_forbidden:${sideEffect}`);
    this.tools.set(spec.name, { ...spec, sideEffect, allowedRoles: spec.allowedRoles ?? ["service"] });
  }

  evaluate(request: LayerRequest): LayerDecision {
    if (request.action !== "tool.call") return decision("HERRAMIENTAS", "SKIP", "action_not_handled");
    try {
      const name = requireText(request.payload.tool, "tool_name");
      const tool = this.tools.get(name);
      if (!tool) return decision("HERRAMIENTAS", "DENIED", "tool_not_registered", { tool: name });
      const allowed = tool.allowedRoles ?? [];
      if (!request.roles.some(role => allowed.includes(role))) {
        return decision("HERRAMIENTAS", "DENIED", "tool_role_not_allowed", { tool: name });
      }
      if (tool.requiresApproval && request.payload.human_approved !== true) {
        return decision("HERRAMIENTAS", "DENIED", "tool_requires_human_approval", { tool: name });
      }
      const args = request.payload.arguments ?? {};
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("tool_arguments_must_be_object");
      const result = tool.handler(args as Record<string, unknown>);
      return decision("HERRAMIENTAS", "OK", "tool_executed", {
        tool: name, sideEffect: tool.sideEffect ?? "none", result,
      });
    } catch (error) {
      return decision("HERRAMIENTAS", "BLOCKED", errorMessage(error));
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
