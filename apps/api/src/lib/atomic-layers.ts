import { randomUUID } from "node:crypto";
import {
  AccessLayer,
  AXYRON_SYSTEM_PROMPT,
  CacheLayer,
  GuardrailLayer,
  LayerStack,
  ObservabilityLayer,
  PromptLayer,
  RagLayer,
  RouterLayer,
  ToolLayer,
  type KnowledgeItem,
  type PromptHistoryItem,
  type StackResult,
} from "../../../../packages/atomic-layers/src/index.ts";

type AuthenticatedChatUser = {
  id: string;
  role: string;
  status?: string;
};

const KNOWN_DB_ROLES = new Set(["user", "admin"]);

function deriveChatRoles(user: AuthenticatedChatUser): readonly string[] {
  // Roles are derived only from server-authenticated context. Client input is ignored.
  if (user.status && user.status !== "active") return [];
  if (!KNOWN_DB_ROLES.has(user.role)) return [];
  return [user.role];
}

function chatPermissionsFor(role: string): Record<string, readonly string[]> {
  // Deny-by-default: only authenticated user/admin roles can invoke chat pipeline actions.
  // tool.call remains registered in stack but no tools are exposed; access still requires role.
  return {
    "prompt.compose": [role],
    "rag.query": [role],
    "tool.call": [role],
    "route.task": [role],
    "cache.get": [role],
    "cache.put": [role],
    "observe.emit": [role],
  };
}

const MAX_HISTORY_ITEMS = 40;
const MAX_HISTORY_CHARS = 16_000;

/** Keep the most recent turns; drop the oldest first when the character budget is exceeded. */
function normalizeHistory(history: readonly PromptHistoryItem[] | undefined): PromptHistoryItem[] {
  if (!Array.isArray(history)) return [];
  const kept: PromptHistoryItem[] = [];
  let chars = 0;
  for (let index = history.length - 1; index >= 0 && kept.length < MAX_HISTORY_ITEMS; index -= 1) {
    const item = history[index];
    if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
    const content = typeof item.content === "string" ? item.content.trim() : "";
    if (!content) continue;
    if (chars + content.length > MAX_HISTORY_CHARS) break;
    kept.push({ role: item.role, content });
    chars += content.length;
  }
  return kept.reverse();
}

function buildStackForActor(actorId: string, roles: readonly string[]): LayerStack {
  const role = roles[0];
  return new LayerStack({
    access: new AccessLayer(chatPermissionsFor(role), { [actorId]: [...roles] }),
    guardrails: new GuardrailLayer(),
    prompt: new PromptLayer(),
    rag: new RagLayer([], 5),
    tools: new ToolLayer(),
    cache: new CacheLayer(),
    router: new RouterLayer(["aee"]),
    observability: new ObservabilityLayer(),
  });
}

export function approvedKnowledgeItems(): readonly KnowledgeItem[] {
  // Fail-closed: no runtime-approved corpus items are wired until explicit,
  // reviewed, approved sources and artifacts exist.
  return Object.freeze([]);
}

export interface ChatLayerPreparation {
  ok: boolean;
  traceId: string;
  prompt: string | null;
  routeTarget: string | null;
  ragGrounded: boolean;
  cacheHit: boolean;
  decisions: StackResult[];
  error?: { status: number; code: string; detail: string };
}

function fail(
  traceId: string,
  decisions: StackResult[],
  status: number,
  code: string,
  detail: string,
): ChatLayerPreparation {
  return { ok: false, traceId, prompt: null, routeTarget: null, ragGrounded: false, cacheHit: false, decisions, error: { status, code, detail } };
}

export function prepareChatThroughAtomicLayers(input: {
  actor: AuthenticatedChatUser;
  userMessage: string;
  conversationId: string;
  history?: readonly PromptHistoryItem[];
}): ChatLayerPreparation {
  const traceId = randomUUID();
  const decisions: StackResult[] = [];
  const roles = deriveChatRoles(input.actor);
  if (!input.actor?.id || roles.length === 0) {
    return fail(traceId, decisions, 403, "layer_access_rejected", "actor_identity_not_verified");
  }
  const stack = buildStackForActor(input.actor.id, roles);
  const actor = { actorId: input.actor.id, roles, traceId };

  const route = stack.execute("route.task", { ...actor, payload: { task: "chat.inference", target: "aee" } });
  decisions.push(route);
  if (route.status !== "PASS") {
    const status = route.status === "DENIED" ? 403 : 400;
    return fail(traceId, decisions, status, "layer_route_rejected", route.reason);
  }

  let ragGrounded = false;
  const approved = approvedKnowledgeItems();
  // RAG stays fail-closed when no formally approved sources exist.
  if (approved.length === 0) {
    ragGrounded = false;
  } else {
    const rag = stack.execute("rag.query", { ...actor, payload: { query: input.userMessage, top_k: 5 } });
    decisions.push(rag);
    if (rag.status !== "PASS") return fail(traceId, decisions, 400, "layer_rag_rejected", rag.reason);
    ragGrounded = rag.output?.grounded === true;
  }

  // Cache layer is exercised for grounded, non-sensitive actions only. Prompts and
  // user-derived text are never cached (avoids sensitive storage/cross-user reuse).
  const cacheProbe = stack.execute("cache.get", { ...actor, payload: { action: "route.task", task: "chat.inference", target: "aee" } });
  decisions.push(cacheProbe);
  if (cacheProbe.status !== "PASS") return fail(traceId, decisions, 400, "layer_cache_rejected", cacheProbe.reason);
  const cacheHit = cacheProbe.output?.hit === true;

  // Observability is recorded per step by stack.finish(); emit a safe trace marker.
  const observe = stack.execute("observe.emit", { ...actor, payload: { event: "chat.pipeline.prepared" } });
  decisions.push(observe);
  if (observe.status !== "PASS") return fail(traceId, decisions, 400, "layer_observability_rejected", observe.reason);

  const promptPayload = {
    system: AXYRON_SYSTEM_PROMPT,
    user: input.userMessage,
    history: normalizeHistory(input.history),
    context: [] as Array<{ text: string; provenance: string; approved: true }>,
  };
  const composed = stack.execute("prompt.compose", { ...actor, payload: promptPayload });
  decisions.push(composed);
  if (composed.status !== "PASS") {
    return fail(traceId, decisions, 400, "layer_prompt_rejected", composed.reason);
  }
  const prompt = typeof composed.output?.prompt === "string" ? composed.output.prompt : null;
  if (!prompt) return fail(traceId, decisions, 500, "layer_prompt_invalid", "prompt_output_missing");

  return {
    ok: true,
    traceId,
    prompt,
    routeTarget: "aee",
    ragGrounded,
    cacheHit,
    decisions,
  };
}

// Test helper: stack is now per-actor/request; keep API for existing callers.
export function resetAtomicLayersStackForTests(): void {}

