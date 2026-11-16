import {
  AEE_WORKER_SCHEMA_VERSION,
  type AeeJsonSchema,
  type AeeWorkerContract,
  type AeeWorkerEngineId,
} from "@axyron/aee-contracts";
import { AEE_WORKERS } from "./registry.ts";

const string = (description?: string, maxLength = 4_000): AeeJsonSchema => ({
  type: "string",
  ...(description ? { description } : {}),
  minLength: 1,
  maxLength,
});
const optionalString = (description?: string, maxLength = 4_000): AeeJsonSchema => ({
  type: "string",
  ...(description ? { description } : {}),
  maxLength,
});
const number = (minimum = 0, maximum = 1): AeeJsonSchema => ({
  type: "number", minimum, maximum,
});
const boolean = (): AeeJsonSchema => ({ type: "boolean" });
const stringArray = (description?: string): AeeJsonSchema => ({
  type: "array",
  ...(description ? { description } : {}),
  items: string(undefined, 2_000),
  maxItems: 200,
});
const object = (
  properties: Readonly<Record<string, AeeJsonSchema>> = {},
  required: readonly string[] = [],
  additionalProperties = false,
): AeeJsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties,
});
const record = (description?: string): AeeJsonSchema => object({}, [], true);

const contextSchema = object({
  objective: string("Objective or request being worked on", 2_000),
  requester: optionalString(undefined, 120),
  constraints: stringArray(),
}, ["objective"]);

function inputSchema(
  extra: Readonly<Record<string, AeeJsonSchema>>,
  required: readonly string[],
): AeeJsonSchema {
  return object({
    objective: string("Objective or request being worked on", 2_000),
    context: contextSchema,
    ...extra,
  }, ["objective", ...required]);
}

const artifactSchema = record("Structured references to immutable artifacts, never credentials");

function outputSchema(result: AeeJsonSchema): AeeJsonSchema {
  return object({
    summary: string(undefined, 2_000),
    status: { type: "string", enum: ["completed", "needs_review", "blocked"] },
    findings: stringArray(),
    artifacts: artifactSchema,
    result,
    confidence: number(),
    warnings: stringArray(),
  }, ["summary", "status", "findings", "artifacts", "result", "confidence", "warnings"]);
}

const planResult = object({
  steps: {
    type: "array",
    minItems: 1,
    maxItems: 100,
    items: object({
      stepId: string(undefined, 120),
      description: string(undefined, 1_000),
      dependsOn: stringArray(),
      requiredCapabilities: stringArray(),
      engine: { type: "string", enum: ["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"] },
      risk: { type: "string", enum: ["read_only", "proposal", "controlled_write"] },
    }, ["stepId", "description", "dependsOn", "requiredCapabilities", "engine", "risk"]),
  },
  criticalPath: stringArray(),
}, ["steps", "criticalPath"]);

const analysisResult = object({
  analysis: string(undefined, 8_000),
  items: {
    type: "array",
    maxItems: 500,
    items: record(),
  },
  recommendations: stringArray(),
}, ["analysis", "items", "recommendations"]);

const proposalResult = object({
  proposal: record(),
  requiresApproval: { type: "boolean", const: true },
  applied: { type: "boolean", const: false },
  targetEngine: { type: "string", enum: ["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"] },
}, ["proposal", "requiresApproval", "applied", "targetEngine"]);

const recordResult = object({
  recordId: string(undefined, 200),
  persisted: boolean(),
  localOnly: { type: "boolean", const: true },
  evidenceReference: optionalString(undefined, 300),
}, ["recordId", "persisted", "localOnly"]);

const reviewResult = object({
  verdict: { type: "string", enum: ["pass", "fail", "needs_review"] },
  score: number(0, 100),
  independent: boolean(),
  reasons: stringArray(),
}, ["verdict", "score", "independent", "reasons"]);

const auditResult = object({
  findings: {
    type: "array",
    maxItems: 500,
    items: object({
      id: string(undefined, 120),
      severity: { type: "string", enum: ["info", "low", "medium", "high", "critical"] },
      description: string(undefined, 2_000),
      evidence: optionalString(undefined, 500),
    }, ["id", "severity", "description"]),
  },
  riskLevel: { type: "string", enum: ["info", "low", "medium", "high", "critical"] },
  mitigations: stringArray(),
}, ["findings", "riskLevel", "mitigations"]);

const decisionResult = object({
  decision: { type: "string", enum: ["accept", "reject", "needs_review", "delegated"] },
  rationale: string(undefined, 4_000),
  nextSteps: stringArray(),
}, ["decision", "rationale", "nextSteps"]);

const engineEnum = {
  type: "string",
  enum: ["atomic_core", "memory", "learning", "research", "optimization", "training", "experiment", "evaluation", "evolution", "recovery"],
} as const;

function contract(
  workerId: string,
  taskType: string,
  engines: readonly AeeWorkerEngineId[],
  input: AeeJsonSchema,
  result: AeeJsonSchema,
  maxConcurrency = 2,
  evidenceRequired = true,
): AeeWorkerContract {
  const definition = AEE_WORKERS.find((entry) => entry.id === workerId);
  if (!definition) throw new Error(`unknown_worker_contract:${workerId}`);
  return Object.freeze({
    workerId,
    taskTypes: Object.freeze([taskType]),
    engines: Object.freeze([...engines]),
    inputSchema: input,
    outputSchema: outputSchema(result),
    structuredOutput: Object.freeze({
      name: `axyron_worker_${workerId.replace(/[^a-zA-Z0-9_-]/g, "_")}_${taskType}`.slice(0, 64),
      schema: outputSchema(result),
      strict: true as const,
      schemaVersion: AEE_WORKER_SCHEMA_VERSION,
    }),
    evidenceRequired,
    maxConcurrency,
    risk: definition.risk,
  });
}

const planInput = inputSchema({
  constraints: stringArray(),
  requiredEngines: { type: "array", maxItems: 10, items: engineEnum },
}, ["constraints"]);

const analysisInput = inputSchema({
  subject: string(undefined, 500),
  references: stringArray(),
  parameters: record(),
}, ["subject", "references"]);

const proposalInput = inputSchema({
  subject: string(undefined, 500),
  rationale: string(undefined, 4_000),
  parameters: record(),
}, ["subject", "rationale"]);

const recordInput = inputSchema({
  subject: string(undefined, 500),
  payload: record(),
  parameters: record(),
}, ["subject", "payload"]);

export const AEE_WORKER_CONTRACTS: Readonly<Record<string, AeeWorkerContract>> = Object.freeze({
  "worker-01": contract("worker-01", "plan_objective", ["atomic_core"], planInput, planResult),
  "worker-02": contract("worker-02", "orchestrate_plan", ["atomic_core", "evaluation"], inputSchema({
    planId: string(undefined, 200),
    steps: { type: "array", minItems: 1, maxItems: 100, items: record() },
  }, ["planId", "steps"]), planResult),
  "worker-03": contract("worker-03", "supervise_workers", ["atomic_core", "evaluation"], inputSchema({
    assignments: { type: "array", maxItems: 200, items: record() },
    failedTaskIds: stringArray(),
  }, ["assignments", "failedTaskIds"]), decisionResult),
  "worker-04": contract("worker-04", "manage_memory", ["memory"], inputSchema({
    namespace: string(undefined, 200),
    key: string(undefined, 200),
    action: { type: "string", enum: ["put", "get", "list"] },
    content: record(),
  }, ["namespace", "key", "action", "content"]), recordResult),
  "worker-05": contract("worker-05", "curate_knowledge", ["memory", "research"], inputSchema({
    sourceIds: stringArray(),
    classification: { type: "string", enum: ["public", "internal", "restricted"] },
  }, ["sourceIds", "classification"]), analysisResult),
  "worker-06": contract("worker-06", "audit_memory", ["memory", "evaluation"], inputSchema({
    namespace: optionalString(undefined, 200),
    checkDuplicates: boolean(),
    checkConflicts: boolean(),
  }, ["checkDuplicates", "checkConflicts"]), auditResult),
  "worker-07": contract("worker-07", "research_topic", ["research", "memory"], inputSchema({
    topic: string(undefined, 500),
    sources: stringArray(),
  }, ["topic", "sources"]), recordResult),
  "worker-08": contract("worker-08", "analyze_technical", ["research", "evaluation"], analysisInput, analysisResult),
  "worker-09": contract("worker-09", "investigate_scientific", ["research", "evaluation"], analysisInput, analysisResult),
  "worker-10": contract("worker-10", "analyze_learning", ["learning", "evaluation", "memory"], inputSchema({
    learningId: string(undefined, 200),
    metrics: record(),
  }, ["learningId", "metrics"]), analysisResult),
  "worker-11": contract("worker-11", "curate_dataset", ["learning", "evaluation"], inputSchema({
    datasetRef: string(undefined, 300),
    expectedRecords: { type: "integer", minimum: 0 },
    checks: stringArray(),
  }, ["datasetRef", "expectedRecords", "checks"]), analysisResult),
  "worker-12": contract("worker-12", "plan_learning", ["learning", "atomic_core"], planInput, planResult),
  "worker-13": contract("worker-13", "integrate_knowledge", ["learning", "memory"], inputSchema({
    items: { type: "array", minItems: 1, maxItems: 200, items: record() },
    targetNamespace: string(undefined, 200),
  }, ["items", "targetNamespace"]), proposalResult),
  "worker-14": contract("worker-14", "plan_training", ["training", "atomic_core"], inputSchema({
    modelRef: string(undefined, 300),
    datasetRef: string(undefined, 300),
    budget: record(),
  }, ["modelRef", "datasetRef", "budget"]), planResult),
  "worker-15": contract("worker-15", "operate_training", ["training", "evaluation"], inputSchema({
    proposalId: optionalString(undefined, 200),
    modelRef: string(undefined, 300),
    config: record(),
    authorized: boolean(),
  }, ["modelRef", "config", "authorized"]), proposalResult),
  "worker-16": contract("worker-16", "monitor_training", ["training", "experiment"], inputSchema({
    jobRef: optionalString(undefined, 300),
    metrics: record(),
    thresholds: record(),
  }, ["metrics", "thresholds"]), analysisResult),
  "worker-17": contract("worker-17", "design_experiment", ["experiment", "atomic_core"], inputSchema({
    hypothesis: string(undefined, 2_000),
    variables: record(),
    successCriteria: stringArray(),
  }, ["hypothesis", "variables", "successCriteria"]), planResult),
  "worker-18": contract("worker-18", "preflight_experiment", ["experiment", "training"], inputSchema({
    experimentId: string(undefined, 200),
    resources: record(),
    authorizationRef: optionalString(undefined, 200),
  }, ["experimentId", "resources"]), decisionResult),
  "worker-19": contract("worker-19", "analyze_experiment", ["experiment", "evaluation"], inputSchema({
    experimentId: string(undefined, 200),
    observations: record(),
  }, ["experimentId", "observations"]), analysisResult),
  "worker-20": contract("worker-20", "design_benchmark", ["evaluation", "experiment"], inputSchema({
    subject: string(undefined, 500),
    suite: string(undefined, 200),
    metrics: stringArray(),
  }, ["subject", "suite", "metrics"]), planResult),
  "worker-21": contract("worker-21", "evaluate_quality", ["evaluation", "memory"], inputSchema({
    subjectType: string(undefined, 120),
    subjectId: string(undefined, 200),
    suite: string(undefined, 200),
    metrics: record(),
    score: number(0, 100),
  }, ["subjectType", "subjectId", "suite", "metrics", "score"]), recordResult),
  "worker-22": contract("worker-22", "detect_regression", ["evaluation", "experiment"], inputSchema({
    subjectId: string(undefined, 200),
    baseline: record(),
    current: record(),
  }, ["subjectId", "baseline", "current"]), analysisResult),
  "worker-23": contract("worker-23", "optimize_architecture", ["optimization", "research"], proposalInput, proposalResult),
  "worker-24": contract("worker-24", "optimize_code", ["optimization", "evaluation"], proposalInput, proposalResult),
  "worker-25": contract("worker-25", "plan_evolution", ["evolution", "evaluation"], inputSchema({
    lineage: string(undefined, 200),
    version: string(undefined, 120),
    parentVersionId: optionalString(undefined, 200),
    manifest: record(),
  }, ["lineage", "version", "manifest"]), recordResult),
  "worker-26": contract("worker-26", "audit_security", ["research", "evaluation"], inputSchema({
    target: string(undefined, 500),
    scope: stringArray(),
    controls: stringArray(),
  }, ["target", "scope", "controls"]), auditResult),
  "worker-27": contract("worker-27", "analyze_vulnerability", ["research", "evaluation"], inputSchema({
    findingId: string(undefined, 200),
    description: string(undefined, 4_000),
    cvss: number(0, 10),
  }, ["findingId", "description", "cvss"]), analysisResult),
  "worker-28": contract("worker-28", "propose_defense", ["optimization", "evaluation"], inputSchema({
    vulnerabilityId: string(undefined, 200),
    mitigations: stringArray(),
    constraints: stringArray(),
  }, ["vulnerabilityId", "mitigations", "constraints"]), proposalResult),
  "worker-29": contract("worker-29", "diagnose_recovery", ["recovery", "experiment"], inputSchema({
    sourceType: string(undefined, 120),
    sourceId: string(undefined, 200),
    symptoms: stringArray(),
  }, ["sourceType", "sourceId", "symptoms"]), auditResult),
  "worker-30": contract("worker-30", "independent_audit", ["recovery", "evaluation", "memory"], inputSchema({
    subjectType: string(undefined, 120),
    subjectId: string(undefined, 200),
    producerWorkerId: string(undefined, 120),
    evidenceRefs: stringArray(),
    criteria: stringArray(),
  }, ["subjectType", "subjectId", "producerWorkerId", "evidenceRefs", "criteria"]), reviewResult),
});

export function getAeeWorkerContract(workerId: string): AeeWorkerContract | null {
  return AEE_WORKER_CONTRACTS[workerId] ?? null;
}

export function assertAeeWorkerContractCoverage(): {
  workers: number;
  contracts: number;
  enginesCovered: number;
  missingEngines: readonly string[];
  invalidContracts: readonly string[];
} {
  const invalid: string[] = [];
  const engineIds = [
    "atomic_core", "memory", "learning", "research", "optimization",
    "training", "experiment", "evaluation", "evolution", "recovery",
  ] as const;
  const covered = new Set<string>();
  for (const worker of AEE_WORKERS) {
    const entry = AEE_WORKER_CONTRACTS[worker.id];
    if (!entry) {
      invalid.push(worker.id);
      continue;
    }
    if (entry.workerId !== worker.id) invalid.push(worker.id);
    if (entry.taskTypes.length === 0) invalid.push(worker.id);
    if (entry.engines.length === 0) invalid.push(worker.id);
    if (entry.risk !== worker.risk) invalid.push(worker.id);
    if (!entry.structuredOutput || entry.structuredOutput.strict !== true) invalid.push(worker.id);
    for (const engine of entry.engines) covered.add(engine);
  }
  return {
    workers: AEE_WORKERS.length,
    contracts: Object.keys(AEE_WORKER_CONTRACTS).length,
    enginesCovered: covered.size,
    missingEngines: engineIds.filter((engine) => !covered.has(engine)),
    invalidContracts: invalid,
  };
}
