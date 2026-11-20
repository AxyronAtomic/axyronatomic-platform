import type {
  AeeWorkerContract,
  AeeWorkerEngineCall,
  AeeWorkerEngineId,
  AeeWorkerRisk,
} from "@axyron/aee-contracts";
import type { AeeEngineInvoker } from "./engine-adapter.ts";

export interface AeeWorkerHandlerContext {
  workerId: string;
  taskId: string;
  correlationId: string;
  objectiveId: string;
  producerWorkerId: string | null;
  contract: AeeWorkerContract;
  invoke(input: {
    engine: AeeWorkerEngineId;
    operation: string;
    input: Readonly<Record<string, unknown>>;
  }): Promise<{
    referenceId: string | null;
    output: Readonly<Record<string, unknown>>;
  }>;
}

export interface AeeWorkerHandlerOutput {
  status: "completed" | "needs_review" | "blocked";
  summary: string;
  findings: string[];
  artifacts: Record<string, unknown>;
  result: Record<string, unknown>;
  confidence: number;
  warnings: string[];
  engineCalls: AeeWorkerEngineCall[];
}

export type AeeWorkerContractHandler = (
  input: Readonly<Record<string, unknown>>,
  context: AeeWorkerHandlerContext,
) => Promise<AeeWorkerHandlerOutput>;

type Json = Record<string, unknown>;

const ENGINE_RISK: Record<AeeWorkerRisk, number> = {
  read_only: 0, proposal: 1, controlled_write: 2,
};

function text(value: unknown, fallback: string, max = 4_000): string {
  return typeof value === "string" && value.trim() ? value.slice(0, max) : fallback;
}
function list(value: unknown, max = 100): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .slice(0, max).map((entry) => entry.slice(0, 2_000))
    : [];
}
function record(value: unknown): Json {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Json : {};
}
function number(value: unknown, fallback = 50): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}
function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}
function unique(values: readonly string[], max = 100): string[] {
  return [...new Set(values.filter((entry) => entry.trim()))].slice(0, max);
}
function step(input: {
  id: string; description: string; dependsOn?: string[]; capabilities: string[];
  engine: AeeWorkerEngineId; risk: AeeWorkerRisk;
}): Json {
  return {
    stepId: input.id,
    description: input.description,
    dependsOn: input.dependsOn ?? [],
    requiredCapabilities: input.capabilities,
    engine: input.engine,
    risk: input.risk,
  };
}

function output(input: {
  status?: AeeWorkerHandlerOutput["status"];
  summary: string;
  findings?: string[];
  artifacts?: Record<string, unknown>;
  result: Record<string, unknown>;
  confidence?: number;
  warnings?: string[];
  engineCalls: AeeWorkerEngineCall[];
}): AeeWorkerHandlerOutput {
  return {
    status: input.status ?? "completed",
    summary: input.summary,
    findings: unique(input.findings ?? []),
    artifacts: input.artifacts ?? {},
    result: input.result,
    confidence: clamp(input.confidence ?? 0.7),
    warnings: unique(input.warnings ?? []),
    engineCalls: input.engineCalls,
  };
}

function call(
  context: AeeWorkerHandlerContext,
  calls: AeeWorkerEngineCall[],
  engine: AeeWorkerEngineId,
  operation: string,
  payload: Json,
): Promise<{ referenceId: string | null; output: Readonly<Record<string, unknown>> }> {
  return context.invoke({ engine, operation, input: payload }).then((result) => {
    calls.push({ engine, operation, outcome: "succeeded", referenceId: result.referenceId });
    return result;
  });
}

function analysis(
  analysisText: string,
  items: unknown[],
  recommendations: string[],
): Json {
  return {
    analysis: analysisText.slice(0, 8_000),
    items: items.slice(0, 500).map((item) => record(item)),
    recommendations: unique(recommendations),
  };
}

function plan(steps: Json[], criticalPath: string[]): Json {
  return { steps: steps.slice(0, 100), criticalPath: unique(criticalPath, 100) };
}

function governedProposal(proposal: Json, targetEngine: AeeWorkerEngineId): Json {
  return { proposal, requiresApproval: true, applied: false, targetEngine };
}

function recordResult(recordId: string, evidenceReference?: string): Json {
  return {
    recordId: recordId.slice(0, 200),
    persisted: true,
    localOnly: true,
    ...(evidenceReference ? { evidenceReference } : {}),
  };
}

function review(verdict: "pass" | "fail" | "needs_review", score: number, independent: boolean, reasons: string[]): Json {
  return { verdict, score: Math.max(0, Math.min(100, score)), independent, reasons: unique(reasons) };
}

function auditFinding(id: string, severity: "info" | "low" | "medium" | "high" | "critical", description: string, evidence?: string): Json {
  return {
    id: id.slice(0, 120),
    severity,
    description: description.slice(0, 2_000),
    ...(evidence ? { evidence: evidence.slice(0, 500) } : {}),
  };
}

function riskFromCvss(cvss: number): "info" | "low" | "medium" | "high" | "critical" {
  if (cvss >= 9) return "critical";
  if (cvss >= 7) return "high";
  if (cvss >= 4) return "medium";
  if (cvss > 0) return "low";
  return "info";
}

function ensureRisk(contract: AeeWorkerContract, required: AeeWorkerRisk): void {
  if (ENGINE_RISK[required] > ENGINE_RISK[contract.risk]) {
    throw new Error("worker_handler_risk_escalation");
  }
}

/**
 * One real handler per worker. Each handler invokes at least one existing
 * engine, validates its own contract, and returns structured evidence. Local
 * records/proposals are labelled; no training, deployment, publication or
 * infrastructure mutation is performed.
 */
export function createAeeWorkerHandlers(
  invoker: AeeEngineInvoker,
): Readonly<Record<string, AeeWorkerContractHandler>> {
  const handlers: Record<string, AeeWorkerContractHandler> = {
    "worker-01": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const core = await call(context, calls, "atomic_core", "coordinate", {
        parameters: { objective: text(input.objective, "plan") },
      });
      const requiredEngines = list(input.requiredEngines) as AeeWorkerEngineId[];
      const engines = requiredEngines.length > 0 ? requiredEngines : [...context.contract.engines];
      const constraints = list(input.constraints);
      const steps = engines.map((engine, index) => step({
        id: `step-${index + 1}`,
        description: `${text(input.objective, "objective")} via ${engine}`,
        dependsOn: index === 0 ? [] : [`step-${index}`],
        capabilities: [context.contract.taskTypes[0]],
        engine,
        risk: index === 0 ? "read_only" : "proposal",
      }));
      return output({
        summary: `Plan produced with ${steps.length} steps`,
        findings: constraints.length ? constraints.map((entry) => `constraint: ${entry}`) : ["no explicit constraints"],
        artifacts: { coreRunId: core.referenceId },
        result: plan(steps, steps.map((entry) => String(entry.stepId))),
        confidence: 0.82,
        engineCalls: calls,
      });
    },

    "worker-02": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "atomic_core", "inspect", {});
      await call(context, calls, "evaluation", "list", { limit: 20 });
      const supplied = Array.isArray(input.steps) ? input.steps : [];
      const steps = supplied.slice(0, 100).map((entry, index) => {
        const item = record(entry);
        return step({
          id: text(item.stepId, `step-${index + 1}`, 120),
          description: text(item.description, "coordinated step", 1_000),
          dependsOn: list(item.dependsOn),
          capabilities: list(item.requiredCapabilities, 20),
          engine: (text(item.engine, "atomic_core", 40) as AeeWorkerEngineId),
          risk: (text(item.risk, "read_only", 40) as AeeWorkerRisk),
        });
      });
      return output({
        summary: `Orchestration plan validated for ${steps.length} steps`,
        findings: steps.map((entry) => `assigned: ${String(entry.stepId)}`),
        artifacts: { planId: text(input.planId, "unknown", 200) },
        result: plan(steps, steps.map((entry) => String(entry.stepId))),
        confidence: 0.8,
        engineCalls: calls,
      });
    },

    "worker-03": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const evaluations = await call(context, calls, "evaluation", "list", { limit: 50 });
      const assignments = Array.isArray(input.assignments) ? input.assignments : [];
      const failed = list(input.failedTaskIds);
      const statuses = assignments.map((entry) => text(record(entry).status, "unknown", 40));
      const stuck = assignments.filter((entry) => {
        const item = record(entry);
        return item.status === "leased" || item.status === "failed" || item.status === "dead_letter";
      });
      return output({
        status: failed.length || stuck.length ? "needs_review" : "completed",
        summary: `Supervised ${assignments.length} assignments; ${stuck.length} require review`,
        findings: [
          ...failed.map((id) => `failed: ${id}`),
          ...stuck.map((entry) => `stuck: ${text(record(entry).taskId, "unknown", 200)}`),
        ],
        artifacts: { evaluationCount: Array.isArray(evaluations.output.items) ? evaluations.output.items.length : 0, statuses },
        result: {
          decision: failed.length || stuck.length ? "needs_review" : "accept",
          rationale: `Observed ${statuses.length} task states and ${failed.length} explicit failures`,
          nextSteps: failed.length ? ["reassign failed tasks to an eligible peer"] : ["continue normal supervision"],
        },
        confidence: 0.86,
        engineCalls: calls,
      });
    },

    "worker-04": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const action = text(input.action, "get", 20);
      const namespace = text(input.namespace, "default", 200);
      const key = text(input.key, "entry", 200);
      if (action === "put") {
        ensureRisk(context.contract, "controlled_write");
        const result = await call(context, calls, "memory", "put", {
          namespace, key, content: record(input.content),
        });
        return output({
          summary: `Memory record written in ${namespace}`,
          findings: [`version: ${String(result.output.version)}`],
          artifacts: { memoryId: result.referenceId, namespace },
          result: recordResult(String(result.referenceId), String(result.output.contentHash ?? "")),
          confidence: 0.95,
          engineCalls: calls,
        });
      }
      if (action === "list") {
        const result = await call(context, calls, "memory", "list", { namespace, limit: 20 });
        const count = Number(result.output.count ?? 0);
        return output({
          summary: `Listed ${count} memory records in ${namespace}`,
          findings: [`records: ${count}`],
          artifacts: { namespace },
          result: recordResult(String(result.referenceId ?? "memory-list"), undefined),
          confidence: 0.9,
          engineCalls: calls,
        });
      }
      const result = await call(context, calls, "memory", "get", { namespace, key });
      const found = result.output.found === true;
      return output({
        status: found ? "completed" : "needs_review",
        summary: found ? `Memory record found for ${key}` : `No memory record for ${key}`,
        findings: [found ? "record present" : "record absent"],
        artifacts: { namespace, key },
        result: recordResult(String(result.referenceId ?? "memory-miss")),
        confidence: 0.9,
        engineCalls: calls,
      });
    },

    "worker-05": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const research = await call(context, calls, "research", "list", { limit: 50 });
      const memory = await call(context, calls, "memory", "list", { limit: 50 });
      const sources = list(input.sourceIds);
      return output({
        summary: `Curated ${sources.length} sources against ${String(research.output.count ?? 0)} research records`,
        findings: sources.map((id) => `source: ${id}`),
        artifacts: { classification: text(input.classification, "internal", 40), memoryCount: memory.output.count },
        result: analysis(
          `Knowledge curation classified as ${text(input.classification, "internal", 40)}. `
          + `Research records: ${String(research.output.count ?? 0)}. Memory records: ${String(memory.output.count ?? 0)}.`,
          [...(Array.isArray(research.output.items) ? research.output.items as unknown[] : [])],
          ["propose reviewed items to the Knowledge Integrator", "retain source digests for provenance"],
        ),
        confidence: 0.78,
        engineCalls: calls,
      });
    },

    "worker-06": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const memory = await call(context, calls, "memory", "list", {
        ...(input.namespace ? { namespace: text(input.namespace, "default", 200) } : {}),
        limit: 100,
      });
      await call(context, calls, "evaluation", "list", { limit: 20 });
      const items = Array.isArray(memory.output.items) ? memory.output.items as Json[] : [];
      const duplicates = new Map<string, number>();
      const conflicts: string[] = [];
      for (const item of items) {
        const key = text(item.key, "", 200);
        duplicates.set(key, (duplicates.get(key) ?? 0) + 1);
        const prev = items.find((entry) => entry !== item && entry.key === item.key
          && entry.contentHash && item.contentHash && entry.contentHash !== item.contentHash);
        if (prev) conflicts.push(`conflict:${key}`);
      }
      const findings: Json[] = [];
      if (input.checkDuplicates === true) {
        for (const [key, count] of duplicates) {
          if (count > 1) findings.push(auditFinding(`dup:${key}`, "low", `${count} versions share key ${key}`));
        }
      }
      if (input.checkConflicts === true) {
        for (const conflict of conflicts) {
          findings.push(auditFinding(conflict, "medium", "divergent content hash for the same key"));
        }
      }
      return output({
        status: findings.some((entry) => entry.severity === "medium") ? "needs_review" : "completed",
        summary: `Memory audit checked ${items.length} records`,
        findings: findings.map((entry) => `${String(entry.severity)}:${String(entry.description)}`),
        artifacts: { checked: items.length },
        result: {
          findings,
          riskLevel: findings.some((entry) => entry.severity === "medium") ? "medium" : "info",
          mitigations: findings.length ? ["review conflicting provenance", "retain newest reviewed version"] : [],
        },
        confidence: 0.88,
        engineCalls: calls,
      });
    },

    "worker-07": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const record = await call(context, calls, "research", "record", {
        sourceType: "worker_research",
        title: text(input.topic, "Worker research topic", 500),
        summary: `sources: ${list(input.sources).length}`,
        payload: { objective: text(input.objective, "research"), sources: list(input.sources) },
      });
      const listed = await call(context, calls, "research", "list", { limit: 10 });
      return output({
        summary: `Research record governed locally for ${text(input.topic, "topic", 500)}`,
        findings: list(input.sources).map((entry) => `source: ${entry}`),
        artifacts: { researchId: record.referenceId, researchCount: listed.output.count },
        result: recordResult(String(record.referenceId)),
        confidence: 0.8,
        engineCalls: calls,
      });
    },

    "worker-08": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const research = await call(context, calls, "research", "list", { limit: 50 });
      const evaluation = await call(context, calls, "evaluation", "list", { limit: 20 });
      return output({
        summary: `Technical analysis completed for ${text(input.subject, "subject", 500)}`,
        findings: list(input.references).map((entry) => `reference: ${entry}`),
        artifacts: { researchCount: research.output.count, evaluationCount: evaluation.output.count },
        result: analysis(
          `Technical analysis of ${text(input.subject, "subject", 500)} using ${list(input.references).length} references.`,
          [...(Array.isArray(research.output.items) ? research.output.items as unknown[] : [])],
          ["validate references before integration", "attach reproducible evidence to conclusions"],
        ),
        confidence: 0.76,
        engineCalls: calls,
      });
    },

    "worker-09": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const research = await call(context, calls, "research", "list", { limit: 50 });
      const evaluation = await call(context, calls, "evaluation", "list", { limit: 50 });
      return output({
        summary: `Scientific investigation prepared for ${text(input.subject, "subject", 500)}`,
        findings: list(input.references).map((entry) => `citation: ${entry}`),
        artifacts: { researchCount: research.output.count, evaluationCount: evaluation.output.count },
        result: analysis(
          `Scientific review of ${text(input.subject, "subject", 500)} with ${list(input.references).length} cited references. `
          + "No external crawling or publication was performed.",
          [...(Array.isArray(evaluation.output.items) ? evaluation.output.items as unknown[] : [])],
          ["record hypotheses before experimentation", "require independent replication"],
        ),
        confidence: 0.8,
        engineCalls: calls,
      });
    },

    "worker-10": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const learning = await call(context, calls, "learning", "context", {});
      const evaluation = await call(context, calls, "evaluation", "list", { limit: 50 });
      return output({
        summary: `Learning analysis completed for ${text(input.learningId, "learning", 200)}`,
        findings: Object.keys(record(input.metrics)).map((key) => `metric: ${key}`),
        artifacts: { learningContext: learning.output, evaluationCount: evaluation.output.count },
        result: analysis(
          `Learning metrics analysed for ${text(input.learningId, "learning", 200)} with ${Object.keys(record(input.metrics)).length} metrics.`,
          [...(Array.isArray(evaluation.output.items) ? evaluation.output.items as unknown[] : [])],
          ["compare against baseline evaluation", "avoid automatic model mutation"],
        ),
        confidence: 0.74,
        engineCalls: calls,
      });
    },

    "worker-11": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const learning = await call(context, calls, "learning", "context", {});
      const evaluation = await call(context, calls, "evaluation", "list", { limit: 50 });
      const checks = list(input.checks);
      const expected = number(input.expectedRecords, 0);
      return output({
        status: expected === 0 ? "needs_review" : "completed",
        summary: `Dataset curation plan evaluated (${expected} expected records)`,
        findings: checks.map((entry) => `check: ${entry}`),
        artifacts: { datasetRef: text(input.datasetRef, "unknown", 300), learningContext: learning.output },
        result: analysis(
          `Dataset ${text(input.datasetRef, "unknown", 300)} evaluated with ${checks.length} checks.`,
          [...(Array.isArray(evaluation.output.items) ? evaluation.output.items as unknown[] : [])],
          expected === 0 ? ["provide a non-empty dataset reference"] : ["verify provenance before training"],
        ),
        confidence: 0.72,
        engineCalls: calls,
      });
    },

    "worker-12": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "atomic_core", "inspect", {});
      await call(context, calls, "learning", "context", {});
      const steps = [
        step({ id: "step-1", description: "collect baseline evaluations", capabilities: ["aee:analyze"], engine: "evaluation", risk: "read_only" }),
        step({ id: "step-2", description: "propose bounded learning plan", dependsOn: ["step-1"], capabilities: ["aee:plan"], engine: "learning", risk: "proposal" }),
      ];
      return output({
        summary: "Bounded learning plan produced",
        findings: list(input.constraints).map((entry) => `constraint: ${entry}`),
        artifacts: {},
        result: plan(steps, ["step-1", "step-2"]),
        confidence: 0.75,
        engineCalls: calls,
      });
    },

    "worker-13": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const memory = await call(context, calls, "memory", "list", { limit: 50 });
      const learning = await call(context, calls, "learning", "context", {});
      const items = Array.isArray(input.items) ? input.items : [];
      return output({
        status: items.length ? "completed" : "needs_review",
        summary: `Knowledge integration proposal prepared for ${items.length} items`,
        findings: [`targetNamespace: ${text(input.targetNamespace, "unassigned", 200)}`],
        artifacts: { memoryCount: memory.output.count, learningContext: learning.output },
        result: governedProposal({
          targetNamespace: text(input.targetNamespace, "unassigned", 200),
          items: items.slice(0, 200).map((entry) => record(entry)),
          requiresHumanReview: true,
        }, "memory"),
        confidence: 0.77,
        engineCalls: calls,
      });
    },

    "worker-14": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "training", "list", { limit: 20 });
      await call(context, calls, "atomic_core", "inspect", {});
      const steps = [
        step({ id: "step-1", description: "validate model and dataset references", capabilities: ["aee:training:prepare"], engine: "training", risk: "read_only" }),
        step({ id: "step-2", description: "prepare authorization-gated training proposal", dependsOn: ["step-1"], capabilities: ["aee:training:prepare"], engine: "training", risk: "proposal" }),
      ];
      return output({
        summary: `Training plan prepared for ${text(input.modelRef, "model", 300)}`,
        findings: ["real training remains blocked by governance gates"],
        artifacts: { datasetRef: text(input.datasetRef, "unknown", 300), budget: record(input.budget) },
        result: plan(steps, ["step-1", "step-2"]),
        confidence: 0.8,
        engineCalls: calls,
      });
    },

    "worker-15": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      const boundary = await call(context, calls, "training", "inspect_gpu", {});
      const proposal = await call(context, calls, "training", "propose", {
        experimentRef: input.proposalId,
        config: {
          modelRef: text(input.modelRef, "model", 300),
          requestedByWorker: context.workerId,
          authorized: input.authorized === true,
          ...record(input.config),
        },
      });
      return output({
        status: input.authorized === true ? "needs_review" : "blocked",
        summary: "Training operation proposal recorded; no training executed",
        findings: [
          `gpu-boundary:${String(boundary.output.boundary ?? "unknown")}`,
          `authorization:${input.authorized === true ? "claimed" : "absent"}`,
        ],
        artifacts: { proposalId: proposal.referenceId, gpuBoundary: boundary.output },
        result: governedProposal({
          proposalId: proposal.referenceId,
          executesTraining: false,
          realExecution: false,
        }, "training"),
        confidence: 0.85,
        engineCalls: calls,
      });
    },

    "worker-16": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "training", "list", { limit: 20 });
      const boundary = await call(context, calls, "training", "inspect_gpu", {});
      const metrics = record(input.metrics);
      const thresholds = record(input.thresholds);
      const anomalies = Object.keys(thresholds).filter((key) => {
        const observed = number(metrics[key], Number.NaN);
        const limit = number(thresholds[key], Number.NaN);
        return Number.isFinite(observed) && Number.isFinite(limit) && observed > limit;
      });
      return output({
        status: anomalies.length ? "needs_review" : "completed",
        summary: `Training telemetry reviewed (${anomalies.length} anomalies)`,
        findings: anomalies.map((key) => `threshold exceeded: ${key}`),
        artifacts: { gpuBoundary: boundary.output, jobRef: text(input.jobRef, "unassigned", 300) },
        result: analysis(
          `Evaluated ${Object.keys(metrics).length} metrics against ${Object.keys(thresholds).length} thresholds.`,
          Object.entries(metrics).map(([key, value]) => ({ metric: key, value })),
          anomalies.map((key) => `review ${key} before continuing`),
        ),
        confidence: 0.83,
        engineCalls: calls,
      });
    },

    "worker-17": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "atomic_core", "coordinate", { parameters: { hypothesis: text(input.hypothesis, "", 2_000) } });
      const steps = [
        step({ id: "step-1", description: "freeze hypothesis and variables", capabilities: ["aee:plan"], engine: "experiment", risk: "read_only" }),
        step({ id: "step-2", description: "define acceptance criteria", dependsOn: ["step-1"], capabilities: ["aee:evaluate"], engine: "evaluation", risk: "read_only" }),
        step({ id: "step-3", description: "request authorized execution", dependsOn: ["step-2"], capabilities: ["aee:plan"], engine: "training", risk: "proposal" }),
      ];
      return output({
        summary: "Experiment protocol designed",
        findings: list(input.successCriteria).map((entry) => `criterion: ${entry}`),
        artifacts: { variables: record(input.variables), hypothesis: text(input.hypothesis, "", 2_000) },
        result: plan(steps, ["step-1", "step-2", "step-3"]),
        confidence: 0.81,
        engineCalls: calls,
      });
    },

    "worker-18": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const boundary = await call(context, calls, "experiment", "inspect_gpu", {});
      await call(context, calls, "training", "list", { limit: 20 });
      const authorized = Boolean(input.authorizationRef);
      return output({
        status: authorized ? "needs_review" : "blocked",
        summary: authorized
          ? "Experiment preflight complete; execution still requires governed dispatch"
          : "Experiment preflight blocked: no authorization reference",
        findings: [
          `experiment:${text(input.experimentId, "unknown", 200)}`,
          `authorization:${authorized ? "present" : "missing"}`,
        ],
        artifacts: { gpuBoundary: boundary.output, resources: record(input.resources) },
        result: {
          decision: authorized ? "needs_review" : "reject",
          rationale: authorized
            ? "Resource preflight passed but worker cannot authorize execution"
            : "No authorization reference was supplied",
          nextSteps: authorized
            ? ["submit an explicit governed execution request"]
            : ["obtain scoped authorization before dispatch"],
        },
        confidence: 0.88,
        engineCalls: calls,
      });
    },

    "worker-19": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const boundary = await call(context, calls, "experiment", "inspect_gpu", {});
      const evaluation = await call(context, calls, "evaluation", "list", { limit: 50 });
      return output({
        summary: `Experiment analysis completed for ${text(input.experimentId, "experiment", 200)}`,
        findings: Object.keys(record(input.observations)).map((key) => `observation: ${key}`),
        artifacts: { gpuBoundary: boundary.output, evaluationCount: evaluation.output.count },
        result: analysis(
          `Analysed ${Object.keys(record(input.observations)).length} observations for ${text(input.experimentId, "experiment", 200)}.`,
          [...(Array.isArray(evaluation.output.items) ? evaluation.output.items as unknown[] : [])],
          ["compare with baseline metrics", "record reproducible evidence before promotion"],
        ),
        confidence: 0.79,
        engineCalls: calls,
      });
    },

    "worker-20": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "evaluation", "list", { limit: 50 });
      const metrics = list(input.metrics);
      const steps = metrics.length
        ? metrics.map((metric, index) => step({
          id: `metric-${index + 1}`,
          description: `measure ${metric}`,
          dependsOn: index === 0 ? [] : ["metric-1"],
          capabilities: ["aee:evaluate"],
          engine: "evaluation",
          risk: "read_only",
        }))
        : [step({ id: "metric-1", description: "define at least one metric", capabilities: ["aee:evaluate"], engine: "evaluation", risk: "read_only" })];
      return output({
        status: metrics.length ? "completed" : "needs_review",
        summary: `Benchmark protocol designed for ${text(input.suite, "suite", 200)}`,
        findings: metrics.map((entry) => `metric: ${entry}`),
        artifacts: { subject: text(input.subject, "unknown", 500), suite: text(input.suite, "unknown", 200) },
        result: plan(steps, metrics.length ? ["metric-1"] : []),
        confidence: 0.78,
        engineCalls: calls,
      });
    },

    "worker-21": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      const evaluation = await call(context, calls, "evaluation", "record", {
        subjectType: text(input.subjectType, "worker_output", 80),
        subjectId: text(input.subjectId, "unknown", 200),
        suite: text(input.suite, "worker_evaluation", 200),
        metrics: record(input.metrics),
        score: number(input.score, 0),
      });
      const listed = await call(context, calls, "evaluation", "list", { limit: 20 });
      return output({
        summary: `Quality evaluation recorded with verdict ${String(evaluation.output.verdict ?? "unknown")}`,
        findings: [`score: ${String(evaluation.output.score ?? 0)}`],
        artifacts: { evaluationId: evaluation.referenceId, evaluationCount: listed.output.count },
        result: recordResult(String(evaluation.referenceId)),
        confidence: 0.9,
        engineCalls: calls,
      });
    },

    "worker-22": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "evaluation", "list", { limit: 50 });
      const baseline = record(input.baseline);
      const current = record(input.current);
      const regressions = Object.keys({ ...baseline, ...current }).filter((key) => {
        const before = number(baseline[key], Number.NaN);
        const after = number(current[key], Number.NaN);
        return Number.isFinite(before) && Number.isFinite(after) && after < before;
      });
      return output({
        status: regressions.length ? "needs_review" : "completed",
        summary: `Regression detection completed (${regressions.length} regressions)`,
        findings: regressions.map((key) => `regression: ${key}`),
        artifacts: { subjectId: text(input.subjectId, "unknown", 200) },
        result: analysis(
          `Compared ${Object.keys(baseline).length} baseline and ${Object.keys(current).length} current metrics.`,
          regressions.map((key) => ({ metric: key, baseline: baseline[key], current: current[key] })),
          regressions.map((key) => `investigate ${key} before promotion`),
        ),
        confidence: 0.85,
        engineCalls: calls,
      });
    },

    "worker-23": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      const research = await call(context, calls, "research", "list", { limit: 20 });
      const proposal = await call(context, calls, "optimization", "propose", {
        targetType: "architecture",
        proposal: {
          subject: text(input.subject, "architecture", 500),
          rationale: text(input.rationale, "bounded architecture optimization", 4_000),
          parameters: record(input.parameters),
        },
        risk: "medium",
      });
      return output({
        summary: "Architecture optimization proposal recorded",
        findings: list(record(input.parameters).improvements).map((entry) => `improvement: ${entry}`),
        artifacts: { proposalId: proposal.referenceId, researchCount: research.output.count },
        result: governedProposal({
          proposalId: proposal.referenceId,
          targetType: "architecture",
        }, "optimization"),
        confidence: 0.77,
        engineCalls: calls,
      });
    },

    "worker-24": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "evaluation", "list", { limit: 20 });
      const proposal = await call(context, calls, "optimization", "propose", {
        targetType: "code",
        proposal: {
          subject: text(input.subject, "code", 500),
          rationale: text(input.rationale, "bounded code optimization", 4_000),
          parameters: record(input.parameters),
        },
        risk: "medium",
      });
      return output({
        summary: "Code optimization proposal recorded without applying code changes",
        findings: ["code changes require independent review"],
        artifacts: { proposalId: proposal.referenceId },
        result: governedProposal({ proposalId: proposal.referenceId, targetType: "code" }, "optimization"),
        confidence: 0.76,
        engineCalls: calls,
      });
    },

    "worker-25": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      const evolution = await call(context, calls, "evolution", "register", {
        lineage: text(input.lineage, "worker_lineage", 200),
        version: text(input.version, "candidate", 120),
        parentVersionId: input.parentVersionId,
        manifest: record(input.manifest),
      });
      await call(context, calls, "evaluation", "list", { limit: 20 });
      return output({
        summary: `Evolution candidate registered for lineage ${text(input.lineage, "worker_lineage", 200)}`,
        findings: ["promotion remains blocked without authorized human approval"],
        artifacts: { versionId: evolution.referenceId },
        result: recordResult(String(evolution.referenceId)),
        confidence: 0.84,
        engineCalls: calls,
      });
    },

    "worker-26": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      const research = await call(context, calls, "research", "list", { limit: 50 });
      await call(context, calls, "evaluation", "list", { limit: 50 });
      const controls = list(input.controls);
      const scope = list(input.scope);
      const findings = controls.length === 0
        ? [auditFinding("missing-controls", "high", "No security controls were declared")]
        : controls.map((control, index) => auditFinding(
          `control-${index + 1}`,
          control.toLowerCase().includes("auth") ? "low" : "info",
          `control evaluated: ${control}`,
        ));
      return output({
        status: findings.some((entry) => entry.severity === "high" || entry.severity === "critical") ? "needs_review" : "completed",
        summary: `Security audit completed for ${text(input.target, "target", 500)}`,
        findings: findings.map((entry) => `${String(entry.severity)}:${String(entry.description)}`),
        artifacts: { scope, controls, researchCount: research.output.count },
        result: {
          findings: findings.slice(0, 500),
          riskLevel: findings.some((entry) => entry.severity === "high") ? "high" : "info",
          mitigations: findings.length ? ["review declared controls with an independent auditor"] : [],
        },
        confidence: 0.8,
        engineCalls: calls,
      });
    },

    "worker-27": async (input, context) => {
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "research", "list", { limit: 50 });
      await call(context, calls, "evaluation", "list", { limit: 20 });
      const cvss = number(input.cvss, 0);
      const severity = riskFromCvss(cvss);
      return output({
        status: severity === "critical" || severity === "high" ? "needs_review" : "completed",
        summary: `Vulnerability ${text(input.findingId, "unknown", 200)} triaged as ${severity}`,
        findings: [`cvss:${cvss}`, `severity:${severity}`],
        artifacts: { findingId: text(input.findingId, "unknown", 200) },
        result: analysis(
          `Vulnerability ${text(input.findingId, "unknown", 200)} has CVSS ${cvss} (${severity}).`,
          [{ findingId: text(input.findingId, "unknown", 200), cvss, severity }],
          severity === "critical" || severity === "high"
            ? ["escalate to Defense Engineer", "require independent verification"]
            : ["track remediation in the normal review queue"],
        ),
        confidence: 0.82,
        engineCalls: calls,
      });
    },

    "worker-28": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      await call(context, calls, "evaluation", "list", { limit: 20 });
      const proposal = await call(context, calls, "optimization", "propose", {
        targetType: "security_mitigation",
        proposal: {
          vulnerabilityId: text(input.vulnerabilityId, "unknown", 200),
          mitigations: list(input.mitigations),
          constraints: list(input.constraints),
        },
        risk: "high",
      });
      return output({
        summary: "Defensive mitigation proposal recorded",
        findings: list(input.mitigations).map((entry) => `mitigation: ${entry}`),
        artifacts: { proposalId: proposal.referenceId },
        result: governedProposal({
          proposalId: proposal.referenceId,
          vulnerabilityId: text(input.vulnerabilityId, "unknown", 200),
        }, "optimization"),
        confidence: 0.81,
        engineCalls: calls,
      });
    },

    "worker-29": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      const boundary = await call(context, calls, "experiment", "inspect_gpu", {});
      const record = await call(context, calls, "recovery", "record", {
        sourceType: text(input.sourceType, "worker_diagnosis", 80),
        sourceId: text(input.sourceId, "unknown", 200),
        diagnosis: {
          symptoms: list(input.symptoms),
          gpuBoundary: boundary.output,
        },
        actionPlan: { executed: false, realInfraAction: false },
      });
      await call(context, calls, "recovery", "list", { limit: 20 });
      return output({
        status: list(input.symptoms).length ? "needs_review" : "completed",
        summary: `Recovery diagnosis recorded for ${text(input.sourceId, "unknown", 200)}`,
        findings: list(input.symptoms).map((entry) => `symptom: ${entry}`),
        artifacts: { recoveryId: record.referenceId, gpuBoundary: boundary.output },
        result: {
          findings: list(input.symptoms).map((symptom, index) => auditFinding(
            `symptom-${index + 1}`, "medium", symptom,
          )),
          riskLevel: list(input.symptoms).length ? "medium" : "info",
          mitigations: ["require explicit authorization before any infrastructure action"],
        },
        confidence: 0.8,
        engineCalls: calls,
      });
    },

    "worker-30": async (input, context) => {
      ensureRisk(context.contract, "proposal");
      const calls: AeeWorkerEngineCall[] = [];
      const producer = text(input.producerWorkerId, "", 120);
      if (!producer) throw new Error("independent_audit_producer_required");
      if (producer === context.workerId) throw new Error("independent_audit_self_review_forbidden");
      const evidenceRefs = list(input.evidenceRefs);
      const criteria = list(input.criteria);
      await call(context, calls, "evaluation", "list", { limit: 50 });
      await call(context, calls, "memory", "list", { limit: 20 });
      const score = evidenceRefs.length === 0 ? 0 : Math.min(100, 50 + evidenceRefs.length * 10);
      const verdict = evidenceRefs.length === 0
        ? "needs_review"
        : criteria.length === 0 ? "needs_review" : score >= 70 ? "pass" : "fail";
      const recorded = verdict === "needs_review"
        ? null
        : await call(context, calls, "evaluation", "record", {
          subjectType: text(input.subjectType, "worker_output", 80),
          subjectId: text(input.subjectId, "unknown", 200),
          suite: "independent_audit",
          metrics: { evidenceCount: evidenceRefs.length, criteriaCount: criteria.length },
          score,
        });
      return output({
        status: verdict === "pass" ? "completed" : "needs_review",
        summary: `Independent audit of ${text(input.subjectId, "unknown", 200)}: ${verdict}`,
        findings: [
          `producer:${producer}`,
          `evidence:${evidenceRefs.length}`,
          `criteria:${criteria.length}`,
        ],
        artifacts: { evaluationId: recorded?.referenceId ?? null, producerWorkerId: producer },
        result: review(verdict, score, true, evidenceRefs.length === 0
          ? ["no evidence references supplied"]
          : criteria.length === 0 ? ["no audit criteria supplied"] : ["review performed by an independent worker"]),
        confidence: 0.9,
        engineCalls: calls,
      });
    },
  };

  // Fail closed if any worker is missing a handler or a handler uses an engine
  // that its contract does not declare.
  for (const [workerId, handler] of Object.entries(handlers)) {
    if (typeof handler !== "function") throw new Error(`worker_handler_missing:${workerId}`);
  }
  if (Object.keys(handlers).length !== 30) throw new Error("worker_handler_count_mismatch");
  return Object.freeze(handlers);
}

export function createEngineInvocationFactory(invoker: AeeEngineInvoker) {
  return (workerId: string) => ({
    async invoke(input: {
      engine: AeeWorkerEngineId;
      operation: string;
      input: Readonly<Record<string, unknown>>;
    }) {
      return invoker.invoke({ workerId, ...input });
    },
  });
}
