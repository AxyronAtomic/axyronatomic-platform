export type LayerName =
  | "PROMPT" | "RAG" | "HERRAMIENTAS" | "ACCESOS"
  | "GUARDRAILS" | "CACHE" | "ROUTER" | "OBSERVABILIDAD";

export const LAYER_NAMES: readonly LayerName[] = [
  "PROMPT", "RAG", "HERRAMIENTAS", "ACCESOS",
  "GUARDRAILS", "CACHE", "ROUTER", "OBSERVABILIDAD",
];

export type LayerStatus = "OK" | "BLOCKED" | "DENIED" | "ERROR" | "SKIP";

export interface LayerRequest {
  action: string;
  actorId: string;
  roles: readonly string[];
  payload: Readonly<Record<string, unknown>>;
  traceId: string;
}

export interface LayerDecision {
  layer: LayerName;
  status: LayerStatus;
  reason: string;
  details: Record<string, unknown>;
}

export interface StackResult {
  format: "axyron-complementary-layers-v1";
  traceId: string;
  status: "PASS" | "BLOCKED" | "DENIED" | "ERROR";
  terminalLayer: LayerName;
  reason: string;
  output: Record<string, unknown> | null;
  decisions: LayerDecision[];
  observabilityRecorded: true;
}

export function decision(layer: LayerName, status: LayerStatus, reason: string, details: Record<string, unknown> = {}): LayerDecision {
  return { layer, status, reason, details };
}

export function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${field}_required`);
  return value.trim();
}
