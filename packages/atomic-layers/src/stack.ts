import { randomUUID } from "node:crypto";
import { AccessLayer } from "./access.ts";
import { CacheLayer } from "./cache.ts";
import { GuardrailLayer } from "./guardrails.ts";
import { ObservabilityLayer } from "./observability.ts";
import { PromptLayer } from "./prompt.ts";
import { RagLayer } from "./rag.ts";
import { RouterLayer } from "./router.ts";
import { ToolLayer } from "./tools.ts";
import { LAYER_NAMES, type LayerDecision, type LayerName, type LayerRequest, type StackResult } from "./types.ts";

export interface LayerStackOptions {
  prompt?: PromptLayer;
  rag?: RagLayer;
  tools?: ToolLayer;
  access?: AccessLayer;
  guardrails?: GuardrailLayer;
  cache?: CacheLayer;
  router?: RouterLayer;
  observability?: ObservabilityLayer;
}

export class LayerStack {
  readonly prompt: PromptLayer;
  readonly rag: RagLayer;
  readonly tools: ToolLayer;
  readonly access: AccessLayer;
  readonly guardrails: GuardrailLayer;
  readonly cache: CacheLayer;
  readonly router: RouterLayer;
  readonly observability: ObservabilityLayer;

  constructor(options: LayerStackOptions = {}) {
    this.prompt = options.prompt ?? new PromptLayer();
    this.rag = options.rag ?? new RagLayer();
    this.tools = options.tools ?? new ToolLayer();
    this.access = options.access ?? new AccessLayer();
    this.guardrails = options.guardrails ?? new GuardrailLayer();
    this.cache = options.cache ?? new CacheLayer();
    this.router = options.router ?? new RouterLayer();
    this.observability = options.observability ?? new ObservabilityLayer();
  }

  execute(action: string, options: {
    actorId: string;
    roles: readonly string[];
    payload?: Readonly<Record<string, unknown>>;
    traceId?: string;
  }): StackResult {
    const request: LayerRequest = {
      action,
      actorId: options.actorId,
      roles: [...options.roles],
      payload: options.payload ?? {},
      traceId: options.traceId ?? randomUUID(),
    };
    const decisions: LayerDecision[] = [];
    const access = this.access.check(request);
    decisions.push(access);
    if (access.status !== "OK") return this.finish(request, decisions, access);

    const guardrails = this.guardrails.evaluate(request);
    decisions.push(guardrails);
    if (guardrails.status !== "OK") return this.finish(request, decisions, guardrails);

    const handlers: Record<string, (request: LayerRequest) => LayerDecision> = {
      "prompt.compose": request => this.prompt.evaluate(request),
      "rag.query": request => this.rag.evaluate(request),
      "tool.call": request => this.tools.evaluate(request),
      "route.task": request => this.router.evaluate(request),
      "cache.get": request => this.cache.evaluate(request),
      "cache.put": request => this.cache.evaluate(request),
      "observe.emit": request => this.observability.evaluate(request),
    };
    const handler = handlers[action];
    if (!handler) {
      const blocked = { layer: "ROUTER" as LayerName, status: "DENIED" as const, reason: "unknown_action", details: {} };
      decisions.push(blocked);
      return this.finish(request, decisions, blocked);
    }
    const terminal = handler(request);
    decisions.push(terminal);
    return this.finish(request, decisions, terminal);
  }

  private finish(request: LayerRequest, decisions: LayerDecision[], terminal: LayerDecision): StackResult {
    const byLayer = new Map<LayerName, LayerDecision>(decisions.map(item => [item.layer, item]));
    const complete = LAYER_NAMES.map(name => byLayer.get(name) ?? {
      layer: name, status: "SKIP" as const, reason: "not_reached", details: {},
    });
    this.observability.record(request, terminal.status, {
      reason: terminal.reason, terminalLayer: terminal.layer, layers: complete.map(item => item.layer),
    });
    const ok = terminal.status === "OK";
    return {
      format: "axyron-complementary-layers-v1",
      traceId: request.traceId,
      status: ok ? "PASS" : terminal.status as StackResult["status"],
      terminalLayer: terminal.layer,
      reason: terminal.reason,
      output: ok ? terminal.details : null,
      decisions: complete,
      observabilityRecorded: true,
    };
  }
}

export function buildDefaultStack(options: LayerStackOptions = {}): LayerStack {
  return new LayerStack(options);
}
