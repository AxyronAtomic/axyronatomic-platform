/**
 * Provider-neutral worker protocol contracts.
 *
 * These contracts are intentionally independent from any model provider. The
 * OpenRouter structured-output helper is a thin adapter over the same
 * centralized JSON Schema, so interoperability never depends on OpenRouter.
 */
import type {
  AeeWorkerCapability,
  AeeWorkerRisk,
  AeeWorkerTeam,
} from "./workers.ts";

export const AEE_WORKER_SCHEMA_VERSION = "1.0.0" as const;

export const AEE_WORKER_ENGINE_IDS = [
  "atomic_core",
  "memory",
  "learning",
  "research",
  "optimization",
  "training",
  "experiment",
  "evaluation",
  "evolution",
  "recovery",
] as const;
export type AeeWorkerEngineId = typeof AEE_WORKER_ENGINE_IDS[number];

export const AEE_WORKER_TASK_RISKS = ["read_only", "proposal", "controlled_write"] as const;
export const AEE_WORKER_MESSAGE_KINDS = [
  "task",
  "delegation",
  "result",
  "error",
  "status",
  "review_request",
] as const;
export type AeeWorkerMessageKind = typeof AEE_WORKER_MESSAGE_KINDS[number];

export type AeeJsonSchemaType =
  | "object"
  | "array"
  | "string"
  | "number"
  | "integer"
  | "boolean"
  | "null";

export interface AeeJsonSchema {
  type: AeeJsonSchemaType;
  properties?: Readonly<Record<string, AeeJsonSchema>>;
  required?: readonly string[];
  additionalProperties?: boolean;
  items?: AeeJsonSchema;
  enum?: readonly (string | number | boolean | null)[];
  const?: string | number | boolean | null;
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
  description?: string;
  /** Advisory classification, not a permission grant. */
  "x-axyron-classification"?: "public" | "internal" | "restricted";
}

export interface AeeStructuredOutputContract {
  /** Stable schema name exposed to providers. */
  name: string;
  /** Provider-neutral JSON Schema. Treat as immutable. */
  schema: AeeJsonSchema;
  /** Instructs compatible providers to reject non-conforming output. */
  strict: true;
  schemaVersion: string;
}

export interface AeeWorkerContract {
  workerId: string;
  taskTypes: readonly string[];
  engines: readonly AeeWorkerEngineId[];
  inputSchema: AeeJsonSchema;
  outputSchema: AeeJsonSchema;
  structuredOutput: AeeStructuredOutputContract;
  evidenceRequired: boolean;
  maxConcurrency: number;
  risk: AeeWorkerRisk;
}

export interface AeeWorkerTaskEnvelope {
  schemaVersion: string;
  taskId: string;
  taskType: string;
  objectiveId: string;
  correlationId: string;
  idempotencyKey: string;
  producerWorkerId: string | null;
  targetWorkerId: string;
  team: AeeWorkerTeam;
  requiredCapabilities: readonly AeeWorkerCapability[];
  risk: AeeWorkerRisk;
  input: Readonly<Record<string, unknown>>;
  createdAt: Date;
  deadlineAt: Date;
  attempts: number;
  evidenceRequired: boolean;
  requestedEngine: AeeWorkerEngineId | null;
}

export interface AeeWorkerEngineCall {
  engine: AeeWorkerEngineId;
  operation: string;
  outcome: "succeeded" | "blocked" | "failed";
  referenceId: string | null;
}

export interface AeeWorkerEvidence {
  kind: string;
  reference: string;
  digest: string | null;
}

export interface AeeWorkerResultEnvelope {
  schemaVersion: string;
  resultId: string;
  taskId: string;
  correlationId: string;
  objectiveId: string;
  producerWorkerId: string;
  status: "succeeded" | "blocked" | "failed" | "needs_review";
  output: Readonly<Record<string, unknown>>;
  evidence: readonly AeeWorkerEvidence[];
  engineCalls: readonly AeeWorkerEngineCall[];
  confidence: number;
  warnings: readonly string[];
  producedAt: Date;
}

export interface AeeWorkerErrorEnvelope {
  schemaVersion: string;
  errorId: string;
  taskId: string;
  correlationId: string;
  producerWorkerId: string;
  code: string;
  category: "validation" | "authorization" | "conflict" | "transient" | "permanent" | "internal";
  retryable: boolean;
  message: string;
  occurredAt: Date;
}

export interface AeeWorkerMessageEnvelope {
  schemaVersion: string;
  messageId: string;
  kind: AeeWorkerMessageKind;
  fromWorkerId: string;
  toWorkerId: string | null;
  toTeam: AeeWorkerTeam | null;
  correlationId: string;
  idempotencyKey: string;
  taskId: string | null;
  payload: Readonly<Record<string, unknown>>;
  createdAt: Date;
}

export interface AeeWorkerValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface AeeWorkerValidationResult {
  valid: boolean;
  issues: readonly AeeWorkerValidationIssue[];
}

const MAX_VALIDATION_DEPTH = 24;
const MAX_VALIDATION_NODES = 20_000;
const MAX_STRING_LENGTH = 65_536;

function issue(path: string, code: string, message: string): AeeWorkerValidationIssue {
  return { path, code, message };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * Structural JSON Schema validator for the subset used by AEE contracts.
 * It never invokes accessors and never coerces values.
 */
export function validateAeeJsonSchema(
  schema: AeeJsonSchema,
  value: unknown,
  path = "$",
): AeeWorkerValidationResult {
  const issues: AeeWorkerValidationIssue[] = [];
  let nodes = 0;

  const visit = (current: AeeJsonSchema, input: unknown, at: string, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_VALIDATION_NODES) {
      issues.push(issue(at, "max_nodes", "value exceeds validation node limit"));
      return;
    }
    if (depth > MAX_VALIDATION_DEPTH) {
      issues.push(issue(at, "max_depth", "value exceeds validation depth limit"));
      return;
    }
    if (!current || typeof current !== "object") {
      issues.push(issue(at, "invalid_schema", "schema node is not an object"));
      return;
    }
    if (current.enum && !current.enum.some((entry) => Object.is(entry, input))) {
      issues.push(issue(at, "enum", "value is not one of the allowed enum values"));
    }
    if (Object.hasOwn(current, "const") && !Object.is(current.const, input)) {
      issues.push(issue(at, "const", "value does not match const"));
    }

    switch (current.type) {
      case "object": {
        if (!isPlainObject(input)) {
          issues.push(issue(at, "type", "expected object"));
          return;
        }
        if (Object.getOwnPropertySymbols(input).length) {
          issues.push(issue(at, "symbol_key", "symbol keys are not allowed"));
        }
        const properties = current.properties ?? {};
        for (const required of current.required ?? []) {
          if (!Object.hasOwn(input, required)) {
            issues.push(issue(`${at}.${required}`, "required", "required property is missing"));
          }
        }
        if (current.additionalProperties === false) {
          for (const key of Object.keys(input)) {
            if (!Object.hasOwn(properties, key)) {
              issues.push(issue(`${at}.${key}`, "additional_property", "property is not allowed"));
            }
          }
        }
        for (const [key, childSchema] of Object.entries(properties)) {
          if (!Object.hasOwn(input, key)) continue;
          const descriptor = Object.getOwnPropertyDescriptor(input, key);
          if (!descriptor || !("value" in descriptor) || !descriptor.enumerable) {
            issues.push(issue(`${at}.${key}`, "accessor", "accessor properties are not allowed"));
            continue;
          }
          visit(childSchema, descriptor.value, `${at}.${key}`, depth + 1);
        }
        return;
      }
      case "array": {
        if (!Array.isArray(input)) {
          issues.push(issue(at, "type", "expected array"));
          return;
        }
        if (Object.getPrototypeOf(input) !== Array.prototype || Object.getOwnPropertySymbols(input).length) {
          issues.push(issue(at, "array_shape", "array must be a plain array"));
          return;
        }
        const length = input.length;
        if (!Number.isSafeInteger(length) || length < 0) {
          issues.push(issue(at, "array_shape", "array length is invalid"));
          return;
        }
        if (current.minItems !== undefined && length < current.minItems) {
          issues.push(issue(at, "min_items", `expected at least ${current.minItems} items`));
        }
        if (current.maxItems !== undefined && length > current.maxItems) {
          issues.push(issue(at, "max_items", `expected at most ${current.maxItems} items`));
        }
        const descriptors = Object.getOwnPropertyDescriptors(input);
        if (Object.keys(descriptors).length !== length + 1) {
          issues.push(issue(at, "array_holes", "sparse or extended arrays are not allowed"));
          return;
        }
        for (let index = 0; index < length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
            issues.push(issue(`${at}[${index}]`, "array_owner", "invalid array element"));
            continue;
          }
          if (current.items) visit(current.items, descriptor.value, `${at}[${index}]`, depth + 1);
        }
        return;
      }
      case "string": {
        if (typeof input !== "string") {
          issues.push(issue(at, "type", "expected string"));
          return;
        }
        if (input.length > MAX_STRING_LENGTH) {
          issues.push(issue(at, "max_string", "string exceeds maximum length"));
        }
        if (current.minLength !== undefined && input.length < current.minLength) {
          issues.push(issue(at, "min_length", `expected at least ${current.minLength} characters`));
        }
        if (current.maxLength !== undefined && input.length > current.maxLength) {
          issues.push(issue(at, "max_length", `expected at most ${current.maxLength} characters`));
        }
        if (current.pattern !== undefined) {
          let pattern: RegExp;
          try {
            pattern = new RegExp(current.pattern, "u");
          } catch {
            issues.push(issue(at, "invalid_pattern", "schema pattern is not a valid regular expression"));
            return;
          }
          if (!pattern.test(input)) {
            issues.push(issue(at, "pattern", "string does not match required pattern"));
          }
        }
        return;
      }
      case "number":
      case "integer": {
        if (typeof input !== "number" || !Number.isFinite(input)) {
          issues.push(issue(at, "type", `expected ${current.type}`));
          return;
        }
        if (current.type === "integer" && !Number.isSafeInteger(input)) {
          issues.push(issue(at, "integer", "expected a safe integer"));
        }
        if (current.minimum !== undefined && input < current.minimum) {
          issues.push(issue(at, "minimum", `expected value >= ${current.minimum}`));
        }
        if (current.maximum !== undefined && input > current.maximum) {
          issues.push(issue(at, "maximum", `expected value <= ${current.maximum}`));
        }
        return;
      }
      case "boolean":
        if (typeof input !== "boolean") issues.push(issue(at, "type", "expected boolean"));
        return;
      case "null":
        if (input !== null) issues.push(issue(at, "type", "expected null"));
        return;
      default:
        issues.push(issue(at, "invalid_schema_type", "unsupported schema type"));
    }
  };

  visit(schema, value, path, 0);
  return { valid: issues.length === 0, issues };
}

export function assertAeeJsonSchemaValue(
  schema: AeeJsonSchema,
  value: unknown,
  code = "worker_contract_validation_failed",
): void {
  const result = validateAeeJsonSchema(schema, value);
  if (!result.valid) {
    const detail = result.issues.slice(0, 5).map((entry) => `${entry.path}:${entry.code}`).join(",");
    throw new Error(`${code}:${detail}`);
  }
}

const FORBIDDEN_KEYS = new Set([
  "__proto__", "prototype", "constructor",
  "password", "passwd", "secret", "client_secret", "api_key", "apikey",
  "authorization", "credentials", "private_key", "token", "access_token",
  "refresh_token", "session_token", "worker_token",
]);

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
];

function normalizeKey(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

/**
 * Security validation applied before any worker payload is persisted, sent to
 * another worker, or forwarded to a model provider. It rejects prototype
 * pollution keys, accessor-backed values and common credential shapes.
 */
export function validateAeeWorkerPayloadSecurity(value: unknown): AeeWorkerValidationResult {
  const issues: AeeWorkerValidationIssue[] = [];
  let nodes = 0;
  const seen = new Set<object>();

  const visit = (input: unknown, path: string, depth: number): void => {
    nodes += 1;
    if (nodes > MAX_VALIDATION_NODES || depth > MAX_VALIDATION_DEPTH) {
      issues.push(issue(path, "security_limit", "payload exceeds security validation limits"));
      return;
    }
    if (input === undefined) return; // omitted by JSON serialization
    if (input === null || typeof input === "boolean" || typeof input === "number") {
      if (typeof input === "number" && !Number.isFinite(input)) {
        issues.push(issue(path, "non_finite_number", "non-finite numbers are not allowed"));
      }
      return;
    }
    if (typeof input === "string") {
      if (input.length > MAX_STRING_LENGTH) {
        issues.push(issue(path, "max_string", "string exceeds maximum length"));
      }
      for (const pattern of SECRET_VALUE_PATTERNS) {
        if (pattern.test(input)) {
          issues.push(issue(path, "secret_material", "credential-like value is not allowed"));
          break;
        }
      }
      return;
    }
    if (typeof input !== "object") {
      issues.push(issue(path, "unsupported_value", "unsupported value type"));
      return;
    }
    if (input instanceof Date) {
      if (Object.getPrototypeOf(input) !== Date.prototype
        || Object.getOwnPropertySymbols(input).length) {
        issues.push(issue(path, "object_shape", "date must be a plain Date"));
        return;
      }
      if (!Number.isFinite(input.getTime())) {
        issues.push(issue(path, "invalid_date", "invalid Date is not allowed"));
      }
      return;
    }
    if (seen.has(input)) {
      issues.push(issue(path, "cycle", "cyclic values are not allowed"));
      return;
    }
    seen.add(input);
    try {
      if (Array.isArray(input)) {
        if (Object.getPrototypeOf(input) !== Array.prototype || Object.getOwnPropertySymbols(input).length) {
          issues.push(issue(path, "array_shape", "array must be a plain array"));
          return;
        }
        const descriptors = Object.getOwnPropertyDescriptors(input);
        if (Object.keys(descriptors).length !== input.length + 1) {
          issues.push(issue(path, "array_holes", "sparse or extended arrays are not allowed"));
          return;
        }
        for (let index = 0; index < input.length; index += 1) {
          const descriptor = descriptors[String(index)];
          if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) {
            issues.push(issue(`${path}[${index}]`, "accessor", "accessor elements are not allowed"));
            continue;
          }
          visit(descriptor.value, `${path}[${index}]`, depth + 1);
        }
        return;
      }
      if (!isPlainObject(input)) {
        issues.push(issue(path, "object_shape", "value must be a plain object"));
        return;
      }
      if (Object.getOwnPropertySymbols(input).length) {
        issues.push(issue(path, "symbol_key", "symbol keys are not allowed"));
      }
      const descriptors = Object.getOwnPropertyDescriptors(input);
      for (const [key, descriptor] of Object.entries(descriptors)) {
        if (!descriptor.enumerable || !("value" in descriptor)) {
          issues.push(issue(`${path}.${key}`, "accessor", "accessor properties are not allowed"));
          continue;
        }
        const normalized = normalizeKey(key);
        if (FORBIDDEN_KEYS.has(normalized) || FORBIDDEN_KEYS.has(key)) {
          issues.push(issue(`${path}.${key}`, "forbidden_secret_key", "secret-bearing keys are not allowed"));
          continue;
        }
        visit(descriptor.value, `${path}.${key}`, depth + 1);
      }
    } finally {
      seen.delete(input);
    }
  };

  visit(value, "$", 0);
  return { valid: issues.length === 0, issues };
}

export function assertAeeWorkerPayloadSecurity(value: unknown): void {
  const result = validateAeeWorkerPayloadSecurity(value);
  if (!result.valid) {
    const detail = result.issues.slice(0, 5).map((entry) => `${entry.path}:${entry.code}`).join(",");
    throw new Error(`worker_payload_security_violation:${detail}`);
  }
}

const SECRET_VALUE_REDACTORS = SECRET_VALUE_PATTERNS.map(
  (pattern) => new RegExp(pattern.source, `${pattern.flags}g`),
);

/**
 * Redact credential-shaped substrings before a worker-supplied failure reason
 * is persisted or surfaced. Workers must not be able to launder secrets into
 * durable error fields.
 */
export function sanitizeAeeWorkerErrorText(value: string): string {
  if (typeof value !== "string") throw new Error("invalid_worker_error");
  let text = value;
  for (const redactor of SECRET_VALUE_REDACTORS) {
    text = text.replace(redactor, "[REDACTED]");
  }
  return text.slice(0, 2_000);
}

/**
 * Exponential backoff with 50–100% jitter for retryable worker failures.
 * Callers compute this from the task's attempt count and pass it to fail().
 */
export function aeeRetryNotBeforeMs(nowMs: number, attempts: number, baseMs = 1_000, capMs = 5 * 60_000): number {
  if (!Number.isSafeInteger(nowMs) || nowMs < 0) throw new Error("invalid_retry_now_ms");
  if (!Number.isSafeInteger(attempts) || attempts < 0) throw new Error("invalid_retry_attempts");
  const exp = Math.min(capMs, baseMs * 2 ** Math.max(0, attempts - 1));
  return nowMs + Math.floor(exp / 2 + Math.random() * (exp / 2));
}

function assertDate(value: unknown, path: string): Date {
  if (!(value instanceof Date)) throw new Error(`invalid_worker_envelope:${path}`);
  const time = Date.prototype.getTime.call(value);
  if (!Number.isFinite(time)) throw new Error(`invalid_worker_envelope:${path}`);
  return new Date(time);
}

function assertBoundedString(value: unknown, path: string, max = 200): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(`invalid_worker_envelope:${path}`);
  }
  return value;
}

function assertRisk(value: unknown): AeeWorkerRisk {
  if (value !== "read_only" && value !== "proposal" && value !== "controlled_write") {
    throw new Error("invalid_worker_envelope:risk");
  }
  return value;
}

function assertEngine(value: unknown): AeeWorkerEngineId | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !(AEE_WORKER_ENGINE_IDS as readonly string[]).includes(value)) {
    throw new Error("invalid_worker_envelope:requestedEngine");
  }
  return value as AeeWorkerEngineId;
}

/** Structural, semantic and security validation for a task envelope. */
export function assertAeeWorkerTaskEnvelope(
  value: unknown,
  contract?: AeeWorkerContract,
): asserts value is AeeWorkerTaskEnvelope {
  if (!isPlainObject(value)) throw new Error("invalid_worker_envelope:task");
  assertAeeWorkerPayloadSecurity(value);
  if (value.schemaVersion !== AEE_WORKER_SCHEMA_VERSION) {
    throw new Error("invalid_worker_envelope:schemaVersion");
  }
  assertBoundedString(value.taskId, "taskId");
  const taskType = assertBoundedString(value.taskType, "taskType", 160);
  const objectiveId = assertBoundedString(value.objectiveId, "objectiveId");
  const correlationId = assertBoundedString(value.correlationId, "correlationId");
  const idempotencyKey = assertBoundedString(value.idempotencyKey, "idempotencyKey", 300);
  const targetWorkerId = assertBoundedString(value.targetWorkerId, "targetWorkerId", 120);
  const producerWorkerId = value.producerWorkerId === null
    ? null : assertBoundedString(value.producerWorkerId, "producerWorkerId", 120);
  const team = assertBoundedString(value.team, "team", 120);
  const risk = assertRisk(value.risk);
  const requestedEngine = assertEngine(value.requestedEngine);
  if (!Array.isArray(value.requiredCapabilities) || value.requiredCapabilities.length < 1) {
    throw new Error("invalid_worker_envelope:requiredCapabilities");
  }
  const seen = new Set<string>();
  for (const capability of value.requiredCapabilities) {
    if (typeof capability !== "string" || !capability.trim() || seen.has(capability)) {
      throw new Error("invalid_worker_envelope:requiredCapabilities");
    }
    seen.add(capability);
  }
  if (!isPlainObject(value.input)) throw new Error("invalid_worker_envelope:input");
  const createdAt = assertDate(value.createdAt, "createdAt");
  const deadlineAt = assertDate(value.deadlineAt, "deadlineAt");
  if (deadlineAt.getTime() <= createdAt.getTime()) {
    throw new Error("invalid_worker_envelope:deadlineAt");
  }
  if (!Number.isSafeInteger(value.attempts) || (value.attempts as number) < 0) {
    throw new Error("invalid_worker_envelope:attempts");
  }
  if (typeof value.evidenceRequired !== "boolean") {
    throw new Error("invalid_worker_envelope:evidenceRequired");
  }
  if (contract) {
    if (contract.workerId !== targetWorkerId) throw new Error("worker_contract_target_mismatch");
    if (!contract.taskTypes.includes(taskType)) throw new Error("worker_contract_task_type_unknown");
    // Compare the full risk ordering, not just read_only membership. A
    // proposal contract must never accept a controlled_write task.
    const rank = { read_only: 0, proposal: 1, controlled_write: 2 } as const;
    if (!Object.hasOwn(rank, contract.risk) || !Object.hasOwn(rank, risk)
      || rank[risk] > rank[contract.risk]) {
      throw new Error("worker_contract_risk_escalation");
    }
    if (requestedEngine && !contract.engines.includes(requestedEngine)) {
      throw new Error("worker_contract_engine_not_allowed");
    }
    assertAeeJsonSchemaValue(contract.inputSchema, value.input, "worker_input_schema_invalid");
  }
}

export function assertAeeWorkerResultEnvelope(
  value: unknown,
  contract?: AeeWorkerContract,
): asserts value is AeeWorkerResultEnvelope {
  if (!isPlainObject(value)) throw new Error("invalid_worker_result");
  assertAeeWorkerPayloadSecurity(value);
  if (value.schemaVersion !== AEE_WORKER_SCHEMA_VERSION) throw new Error("invalid_worker_result:schemaVersion");
  assertBoundedString(value.resultId, "resultId");
  assertBoundedString(value.taskId, "taskId");
  assertBoundedString(value.correlationId, "correlationId");
  assertBoundedString(value.objectiveId, "objectiveId");
  const producerWorkerId = assertBoundedString(value.producerWorkerId, "producerWorkerId", 120);
  if (contract && producerWorkerId !== contract.workerId) {
    throw new Error("worker_result_producer_mismatch");
  }
  if (!["succeeded", "blocked", "failed", "needs_review"].includes(String(value.status))) {
    throw new Error("invalid_worker_result:status");
  }
  if (!isPlainObject(value.output)) throw new Error("invalid_worker_result:output");
  if (!Array.isArray(value.evidence)) throw new Error("invalid_worker_result:evidence");
  if (!Array.isArray(value.engineCalls)) throw new Error("invalid_worker_result:engineCalls");
  if (typeof value.confidence !== "number" || !Number.isFinite(value.confidence)
    || value.confidence < 0 || value.confidence > 1) {
    throw new Error("invalid_worker_result:confidence");
  }
  if (!Array.isArray(value.warnings)) throw new Error("invalid_worker_result:warnings");
  assertDate(value.producedAt, "producedAt");
  if (contract) {
    assertAeeJsonSchemaValue(contract.outputSchema, value.output, "worker_output_schema_invalid");
    if (contract.evidenceRequired && value.evidence.length === 0) {
      throw new Error("worker_result_evidence_required");
    }
    for (const call of value.engineCalls) {
      if (!isPlainObject(call)) throw new Error("invalid_worker_result:engineCall");
      if (typeof call.engine !== "string"
        || !(AEE_WORKER_ENGINE_IDS as readonly string[]).includes(call.engine)) {
        throw new Error("invalid_worker_result:engineCall.engine");
      }
      if (!contract.engines.includes(call.engine as AeeWorkerEngineId)) {
        throw new Error("worker_result_engine_not_allowed");
      }
      if (!["succeeded", "blocked", "failed"].includes(String(call.outcome))) {
        throw new Error("invalid_worker_result:engineCall.outcome");
      }
    }
  }
}

export function assertAeeWorkerMessageEnvelope(value: unknown): asserts value is AeeWorkerMessageEnvelope {
  if (!isPlainObject(value)) throw new Error("invalid_worker_message");
  assertAeeWorkerPayloadSecurity(value);
  if (value.schemaVersion !== AEE_WORKER_SCHEMA_VERSION) throw new Error("invalid_worker_message:schemaVersion");
  assertBoundedString(value.messageId, "messageId");
  if (!(AEE_WORKER_MESSAGE_KINDS as readonly string[]).includes(String(value.kind))) {
    throw new Error("invalid_worker_message:kind");
  }
  assertBoundedString(value.fromWorkerId, "fromWorkerId", 120);
  if (value.toWorkerId !== null) assertBoundedString(value.toWorkerId, "toWorkerId", 120);
  if (value.toTeam !== null) assertBoundedString(value.toTeam, "toTeam", 120);
  if (value.toWorkerId === null && value.toTeam === null) {
    throw new Error("invalid_worker_message:recipient");
  }
  assertBoundedString(value.correlationId, "correlationId");
  assertBoundedString(value.idempotencyKey, "idempotencyKey", 300);
  if (value.taskId !== null) assertBoundedString(value.taskId, "taskId");
  if (!isPlainObject(value.payload)) throw new Error("invalid_worker_message:payload");
  assertDate(value.createdAt, "createdAt");
}

export interface AeeOpenRouterResponseFormat {
  type: "json_schema";
  json_schema: {
    name: string;
    strict: true;
    schema: AeeJsonSchema;
  };
}

export interface AeeStructuredOutputResponseFormat {
  response_format: AeeOpenRouterResponseFormat;
}

/**
 * Builds the OpenRouter-compatible structured-output request fragment.
 * Centralized JSON Schema remains the source of truth.
 */
export function buildAeeOpenRouterResponseFormat(
  contract: AeeStructuredOutputContract,
): AeeStructuredOutputResponseFormat {
  if (!contract.name.trim() || !/^[a-zA-Z0-9_-]{1,64}$/.test(contract.name)) {
    throw new Error("invalid_structured_output_name");
  }
  if (contract.strict !== true) throw new Error("structured_output_must_be_strict");
  return {
    response_format: {
      type: "json_schema",
      json_schema: {
        name: contract.name,
        strict: true,
        schema: contract.schema,
      },
    },
  };
}

export type AeeStructuredOutputProvider = "openrouter" | "generic_json_schema";

/**
 * Provider-neutral response-format builder. The generic adapter exposes the
 * same JSON Schema to any provider that understands `response_format`.
 */
export function buildAeeStructuredOutputRequest(
  provider: AeeStructuredOutputProvider,
  contract: AeeStructuredOutputContract,
): AeeStructuredOutputResponseFormat {
  if (provider !== "openrouter" && provider !== "generic_json_schema") {
    throw new Error("unsupported_structured_output_provider");
  }
  return buildAeeOpenRouterResponseFormat(contract);
}

/**
 * Parses and validates model output against the centralized schema. It is
 * provider-independent and applies structural, semantic and security checks.
 */
export function parseAeeStructuredOutput(
  contract: AeeStructuredOutputContract,
  content: string,
): unknown {
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("invalid_structured_output_content");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error("invalid_structured_output_json");
  }
  assertAeeWorkerPayloadSecurity(parsed);
  assertAeeJsonSchemaValue(contract.schema, parsed, "structured_output_schema_invalid");
  return parsed;
}
