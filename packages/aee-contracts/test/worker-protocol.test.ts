import test from "node:test";
import assert from "node:assert/strict";
import {
  AEE_WORKER_SCHEMA_VERSION,
  assertAeeJsonSchemaValue,
  assertAeeWorkerPayloadSecurity,
  assertAeeWorkerResultEnvelope,
  assertAeeWorkerTaskEnvelope,
  buildAeeOpenRouterResponseFormat,
  buildAeeStructuredOutputRequest,
  parseAeeStructuredOutput,
  sanitizeAeeWorkerErrorText,
  validateAeeJsonSchema,
  type AeeJsonSchema,
  type AeeWorkerContract,
  type AeeWorkerResultEnvelope,
  type AeeWorkerTaskEnvelope,
} from "../src/index.ts";

const outputSchema: AeeJsonSchema = {
  type: "object",
  properties: {
    summary: { type: "string", minLength: 1 },
    findings: { type: "array", items: { type: "string" }, maxItems: 10 },
  },
  required: ["summary", "findings"],
  additionalProperties: false,
};

const contract: AeeWorkerContract = {
  workerId: "worker-test",
  taskTypes: ["test_task"],
  engines: ["atomic_core"],
  inputSchema: {
    type: "object",
    properties: { objective: { type: "string", minLength: 1 } },
    required: ["objective"],
    additionalProperties: false,
  },
  outputSchema,
  structuredOutput: {
    name: "axyron_worker_test_task",
    schema: outputSchema,
    strict: true,
    schemaVersion: AEE_WORKER_SCHEMA_VERSION,
  },
  evidenceRequired: true,
  maxConcurrency: 1,
  risk: "read_only",
};

const task: AeeWorkerTaskEnvelope = {
  schemaVersion: AEE_WORKER_SCHEMA_VERSION,
  taskId: "task-1",
  taskType: "test_task",
  objectiveId: "objective-1",
  correlationId: "correlation-1",
  idempotencyKey: "idem-1",
  producerWorkerId: "worker-01",
  targetWorkerId: "worker-test",
  team: "research",
  requiredCapabilities: ["aee:read"],
  risk: "read_only",
  input: { objective: "verify protocol" },
  createdAt: new Date("2030-01-01T00:00:00.000Z"),
  deadlineAt: new Date("2030-01-01T01:00:00.000Z"),
  attempts: 0,
  evidenceRequired: true,
  requestedEngine: "atomic_core",
};

test("builds strict provider-neutral structured output and OpenRouter adapter", () => {
  const neutral = buildAeeStructuredOutputRequest("generic_json_schema", contract.structuredOutput);
  assert.equal(neutral.response_format.json_schema.strict, true);
  assert.equal(neutral.response_format.json_schema.schema, outputSchema);
  const openrouter = buildAeeOpenRouterResponseFormat(contract.structuredOutput);
  assert.deepEqual(openrouter.response_format.json_schema.schema, neutral.response_format.json_schema.schema);
  assert.equal(openrouter.response_format.type, "json_schema");
});

test("validates the JSON Schema subset and rejects extra or missing fields", () => {
  assert.equal(validateAeeJsonSchema(outputSchema, { summary: "ok", findings: [] }).valid, true);
  assert.equal(validateAeeJsonSchema(outputSchema, { summary: "ok" }).valid, false);
  assert.equal(validateAeeJsonSchema(outputSchema, {
    summary: "ok", findings: [], credential: "x",
  }).valid, false);
  assert.throws(() => assertAeeJsonSchemaValue(outputSchema, { summary: "", findings: [] }));
});

test("rejects credential keys and accessor-backed payloads without invoking getters", () => {
  assert.throws(() => assertAeeWorkerPayloadSecurity({ api_key: "not-allowed" }), /forbidden_secret_key/);
  assert.throws(() => assertAeeWorkerPayloadSecurity({ note: "sk-abcdefghijklmnop123456" }), /secret_material/);
  let invoked = false;
  const hostile = Object.defineProperty({}, "objective", {
    enumerable: true,
    get() { invoked = true; return "read"; },
  });
  assert.throws(() => assertAeeWorkerPayloadSecurity(hostile), /accessor/);
  assert.equal(invoked, false);
});

test("redacts credential-shaped material from worker failure text", () => {
  assert.equal(
    sanitizeAeeWorkerErrorText("failed with sk-abcdefghijklmnop123456"),
    "failed with [REDACTED]",
  );
  assert.equal(
    sanitizeAeeWorkerErrorText("token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop"),
    "token [REDACTED]",
  );
  assert.equal(sanitizeAeeWorkerErrorText("plain failure").slice(0, 2_000), "plain failure");
  assert.throws(() => sanitizeAeeWorkerErrorText(42 as unknown as string), /invalid_worker_error/);
});

test("rejects proposal-to-controlled-write escalation without relying on read_only equality", () => {
  const proposalContract = { ...contract, risk: "proposal" as const };
  assert.doesNotThrow(() => assertAeeWorkerTaskEnvelope({ ...task, risk: "proposal" }, proposalContract));
  assert.throws(
    () => assertAeeWorkerTaskEnvelope({ ...task, risk: "controlled_write" }, proposalContract),
    /risk_escalation/,
  );
});

test("task envelopes enforce contract task type, risk and engine boundaries", () => {
  assert.doesNotThrow(() => assertAeeWorkerTaskEnvelope(task, contract));
  assert.throws(
    () => assertAeeWorkerTaskEnvelope({ ...task, risk: "controlled_write" }, contract),
    /risk_escalation/,
  );
  assert.throws(
    () => assertAeeWorkerTaskEnvelope({ ...task, requestedEngine: "training" }, contract),
    /engine_not_allowed/,
  );
  assert.throws(
    () => assertAeeWorkerTaskEnvelope({ ...task, input: { objective: "" } }, contract),
    /input_schema_invalid/,
  );
});

test("parses and validates structured output, failing closed on non-JSON or schema drift", () => {
  assert.deepEqual(parseAeeStructuredOutput(contract.structuredOutput, '{"summary":"ok","findings":[]}'), {
    summary: "ok", findings: [],
  });
  assert.throws(() => parseAeeStructuredOutput(contract.structuredOutput, "not-json"), /invalid_structured_output_json/);
  assert.throws(
    () => parseAeeStructuredOutput(contract.structuredOutput, '{"summary":"ok"}'),
    /structured_output_schema_invalid/,
  );
});

test("result envelopes require evidence and contract-allowed engine calls", () => {
  const result: AeeWorkerResultEnvelope = {
    schemaVersion: AEE_WORKER_SCHEMA_VERSION,
    resultId: "result-1",
    taskId: task.taskId,
    correlationId: task.correlationId,
    objectiveId: task.objectiveId,
    producerWorkerId: contract.workerId,
    status: "succeeded",
    output: { summary: "ok", findings: [] },
    evidence: [{ kind: "test", reference: "ref-1", digest: null }],
    engineCalls: [{ engine: "atomic_core", operation: "inspect", outcome: "succeeded", referenceId: "ref-1" }],
    confidence: 0.9,
    warnings: [],
    producedAt: new Date("2030-01-01T00:00:01.000Z"),
  };
  assert.doesNotThrow(() => assertAeeWorkerResultEnvelope(result, contract));
  assert.throws(
    () => assertAeeWorkerResultEnvelope({ ...result, evidence: [] }, contract),
    /evidence_required/,
  );
  assert.throws(
    () => assertAeeWorkerResultEnvelope({
      ...result,
      engineCalls: [{ engine: "training", operation: "propose", outcome: "succeeded", referenceId: "ref-2" }],
    }, contract),
    /engine_not_allowed/,
  );
});
