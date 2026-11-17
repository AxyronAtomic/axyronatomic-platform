import type {
  AeeObjectiveRecord,
  AeePlanTaskRecord,
  AeeWorkerRisk,
} from "@axyron/aee-contracts";
import { hashCanonical } from "../governance/canonical.ts";
import { AeeResultVerifier } from "./verification.ts";
import {
  createDefaultAeeTaskHandlers,
  type AeeTaskExecutionContext,
  type AeeTaskHandler,
  type AeeTaskHandlerRegistry,
} from "./handlers.ts";
import { AEE_TASK_ROUTES } from "./task-routing.ts";
import type { AeeWorkerOrganization } from "../workers/organization.ts";

const DEFAULT_DEADLINE_MS = 5 * 60_000;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
    : [];
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

function firstNumber(min: number, max: number, ...values: unknown[]): number {
  for (const value of values) {
    if (typeof value === "number" && Number.isFinite(value)) {
      return Math.min(max, Math.max(min, value));
    }
  }
  return min;
}

function clampList(value: readonly string[], fallback: readonly string[], limit = 200): string[] {
  const chosen = value.length ? value : fallback;
  return chosen.slice(0, limit);
}

function contextInput(objective: AeeObjectiveRecord, task: AeePlanTaskRecord) {
  const metadata = asRecord(objective.metadata);
  const payload = asRecord(task.payload);
  return {
    objective: `${objective.title}: ${objective.description}`.slice(0, 2_000),
    context: {
      objective: task.title.slice(0, 2_000),
      requester: objective.actorId.slice(0, 120),
      constraints: strings(metadata.constraints).slice(0, 200),
    },
    metadata,
    payload,
  };
}

function workerInput(
  objective: AeeObjectiveRecord,
  task: AeePlanTaskRecord,
  dependencyResults: AeeTaskExecutionContext["dependencyResults"],
): Record<string, unknown> {
  const base = contextInput(objective, task);
  const metadata: Record<string, unknown> = base.metadata;
  const payload: Record<string, unknown> = base.payload;
  const workerBase = { objective: base.objective, context: base.context };
  const facts = { ...metadata, ...payload };
  const upstream = Object.entries(dependencyResults);
  const firstUpstream = upstream[0]?.[1];
  const subject = firstString(
    facts.subject,
    facts.topic,
    facts.target,
    objective.title,
  ).slice(0, 500);
  const references = clampList(
    [...strings(facts.references), ...strings(facts.sources), ...upstream.map(([id]) => id)],
    ["objective-declared-context"],
  );
  const constraints = clampList(strings(facts.constraints), strings(metadata.constraints), 200);
  const parameters = {
    payloadKeys: Object.keys(payload).sort(),
    dependencyKeys: upstream.map(([id]) => id).sort(),
    upstreamSummary: typeof firstUpstream?.summary === "string" ? firstUpstream.summary : null,
    measurements: asRecord(metadata.measurements),
  };

  switch (task.type) {
    case "objective_analysis":
    case "technical_analysis":
      return { ...workerBase, subject, references, parameters };
    case "dependency_planning": {
      return {
        ...workerBase,
        constraints,
        requiredEngines: clampList(strings(facts.requiredEngines), ["atomic_core"], 10),
      };
    }
    case "source_research":
      return {
        ...workerBase,
        topic: subject,
        sources: clampList([...strings(facts.sources), ...strings(metadata.sources)], []),
      };
    case "security_audit":
      return {
        ...workerBase,
        target: subject.slice(0, 500),
        scope: clampList([...strings(facts.scope), ...strings(metadata.targets)], ["declared_scope"]),
        controls: clampList(strings(facts.controls), [
          "authorization_required", "least_privilege", "no_secret_exposure",
        ]),
      };
    case "vulnerability_triage":
      return {
        ...workerBase,
        findingId: firstString(facts.findingId, task.id).slice(0, 200),
        description: firstString(facts.description, objective.description, "declared vulnerability triage").slice(0, 4_000),
        cvss: firstNumber(0, 10, facts.cvss, 0),
        parameters: { ...parameters, upstream: upstream.map(([id, value]) => ({ id, ok: value.ok })) },
      };
    case "defense_planning":
      return {
        ...workerBase,
        vulnerabilityId: firstString(facts.vulnerabilityId, task.dependsOn[0], task.id).slice(0, 200),
        mitigations: clampList(strings(facts.mitigations), ["require explicit authorization before remediation"]),
        constraints,
      };
    case "benchmark_measurement": {
      const measurements = asRecord(metadata.measurements);
      return {
        ...workerBase,
        subject,
        suite: firstString(facts.suite, objective.kind, "declared_measurements").slice(0, 200),
        metrics: clampList(
          [...strings(facts.metrics), ...Object.keys(measurements)],
          ["quality", "latency"],
        ),
      };
    }
    case "quality_evaluation": {
      const measurements = asRecord(metadata.measurements);
      return {
        ...workerBase,
        subjectType: "aee_objective",
        subjectId: objective.id.slice(0, 200),
        suite: firstString(facts.suite, `${objective.kind}_quality`).slice(0, 200),
        metrics: { ...measurements, dependencyCount: upstream.length },
        score: firstNumber(0, 100, facts.score, measurements.score, 0),
      };
    }
    case "regression_check":
    case "test_planning": {
      const measurements = asRecord(metadata.measurements);
      const baseline = asRecord(metadata.baseline);
      const current = asRecord(metadata.candidate);
      return {
        ...workerBase,
        subjectId: firstString(facts.subjectId, objective.id).slice(0, 200),
        baseline: Object.keys(baseline).length ? baseline : measurements,
        current: Object.keys(current).length ? current : measurements,
      };
    }
    case "learning_analysis":
      return {
        ...workerBase,
        learningId: firstString(facts.learningId, objective.id).slice(0, 200),
        metrics: { ...asRecord(metadata.measurements), dependencyCount: upstream.length },
      };
    case "data_curation":
      return {
        ...workerBase,
        datasetRef: firstString(facts.datasetRef, strings(metadata.datasets)[0], objective.id).slice(0, 300),
        expectedRecords: Math.max(0, Math.trunc(firstNumber(0, Number.MAX_SAFE_INTEGER, facts.expectedRecords, 0))),
        checks: clampList(strings(facts.checks), ["provenance", "schema", "duplicates"]),
      };
    case "learning_plan":
      return {
        ...workerBase,
        constraints,
        requiredEngines: clampList(strings(facts.requiredEngines), ["learning", "evaluation"], 10),
      };
    case "code_review":
    case "architecture_review":
      return {
        ...workerBase,
        subject,
        rationale: firstString(facts.rationale, task.title, "review declared change without mutating it").slice(0, 4_000),
        parameters,
      };
    case "recovery_diagnosis":
    case "recovery_planning":
      return {
        ...workerBase,
        sourceType: firstString(facts.sourceType, "objective").slice(0, 120),
        sourceId: firstString(facts.sourceId, objective.id).slice(0, 200),
        symptoms: clampList(
          [...strings(facts.symptoms), ...strings(metadata.failures), ...upstream.map(([, value]) => String(value.summary ?? ""))],
          ["no failure symptoms declared"],
        ),
      };
    case "training_readiness":
      return {
        ...workerBase,
        modelRef: firstString(facts.modelRef, strings(metadata.targets)[0], "declared_model").slice(0, 300),
        datasetRef: firstString(facts.datasetRef, strings(metadata.datasets)[0], "declared_dataset").slice(0, 300),
        budget: { constraints, config: asRecord(metadata.trainingConfig) },
      };
    case "training_telemetry_review":
      return {
        ...workerBase,
        jobRef: firstString(facts.jobRef, objective.id).slice(0, 300),
        metrics: asRecord(metadata.measurements),
        thresholds: asRecord(facts.thresholds),
      };
    case "experiment_design":
      return {
        ...workerBase,
        hypothesis: firstString(facts.hypothesis, objective.description, task.title).slice(0, 2_000),
        variables: asRecord(facts.variables),
        successCriteria: clampList(strings(facts.successCriteria), constraints.length ? constraints : ["bounded evidence recorded"]),
      };
    case "experiment_readiness":
      return {
        ...workerBase,
        experimentId: firstString(facts.experimentId, objective.id).slice(0, 200),
        resources: asRecord(facts.resources),
        authorizationRef: typeof facts.authorizationRef === "string" ? facts.authorizationRef.slice(0, 120) : undefined,
      };
    case "experiment_analysis":
      return {
        ...workerBase,
        experimentId: firstString(facts.experimentId, objective.id).slice(0, 200),
        observations: { ...asRecord(metadata.results), dependencyCount: upstream.length },
      };
    case "result_verification": {
      const reviewOf = strings(asRecord(task.payload).reviewOf);
      const verifiedResults: Record<string, string> = {};
      for (const target of reviewOf) {
        const result = dependencyResults[target];
        if (!result) continue;
        const { resultHash: _storedHash, ...envelope } = result;
        verifiedResults[target] = hashCanonical(envelope);
      }
      return {
        ...workerBase,
        subjectType: "objective_result",
        subjectId: task.id.slice(0, 200),
        producerWorkerId: "worker-02",
        evidenceRefs: clampList(Object.keys(verifiedResults), ["no_dependency_results"]),
        criteria: ["recomputed_result_hash", "upstream_verified", "independent_review"],
      };
    }
    default:
      return { ...workerBase, subject, references, parameters };
  }
}

function wrapWorkerResult(input: {
  task: AeePlanTaskRecord;
  workerId: string;
  envelope: Awaited<ReturnType<AeeWorkerOrganization["executeContractTask"]>>;
  dependencyResults: AeeTaskExecutionContext["dependencyResults"];
}): Record<string, unknown> {
  const { task, workerId, envelope, dependencyResults } = input;
  const status = envelope.output.status;
  const ok = status !== "blocked" && envelope.warnings.every((warning) => !warning.startsWith("fatal:"));
  const checks: Record<string, boolean> = {
    contractValidated: true,
    workerResultAccepted: status !== "blocked",
    evidenceRecorded: envelope.evidence.length > 0,
    engineCallsRecorded: envelope.engineCalls.length > 0,
    reviewNotRequired: status !== "needs_review",
    outputBounded: Buffer.byteLength(JSON.stringify(envelope.output), "utf8") <= 256 * 1024,
  };
  const result: Record<string, unknown> = {
    ok,
    mode: "worker_contract",
    summary: envelope.output.summary,
    checks,
    findings: envelope.output.findings,
    artifacts: envelope.output.artifacts,
    workerResult: envelope.output.result,
    worker: {
      workerId,
      resultId: envelope.resultId,
      status,
      confidence: envelope.output.confidence,
    },
    evidence: envelope.evidence,
    engineCalls: envelope.engineCalls,
    warnings: envelope.warnings,
    producedAt: envelope.producedAt.toISOString(),
  };
  if (task.type === "result_verification") {
    const reviewOf = strings(asRecord(task.payload).reviewOf);
    const targetHashes: Record<string, string> = {};
    for (const target of reviewOf) {
      const upstream = dependencyResults[target];
      if (!upstream) continue;
      const { resultHash: _storedHash, ...body } = upstream;
      targetHashes[target] = hashCanonical(body);
    }
    result.verifiedTaskId = task.id;
    result.recomputedHash = hashCanonical(targetHashes);
    result.targetHashes = targetHashes;
  }
  return result;
}

export function createWorkerTaskHandlers(
  organization: AeeWorkerOrganization,
  options: { deadlineMs?: number; now?: () => Date } = {},
): AeeTaskHandlerRegistry {
  const handlers = createDefaultAeeTaskHandlers();
  const verifier = new AeeResultVerifier();
  const now = options.now ?? (() => new Date());
  const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;

  for (const [taskType, route] of Object.entries(AEE_TASK_ROUTES)) {
    const handler: AeeTaskHandler = async (context) => {
      const contract = organization.registry.getContract(route.workerId);
      if (!contract) throw new Error(`worker_contract_missing:${route.workerId}`);
      const input = workerInput(context.objective, context.task, context.dependencyResults);
      const startedAt = now();
      const envelope = await organization.executeContractTask({
        workerId: route.workerId,
        taskId: context.task.id,
        objectiveId: context.objective.id,
        correlationId: context.objective.id,
        idempotencyKey: `${context.task.id}:${context.task.attempts}:${route.workerId}`,
        producerWorkerId: context.task.type === "result_verification" ? "worker-02" : null,
        input,
        requiredCapabilities: context.task.requiredCapabilities,
        risk: context.task.risk as AeeWorkerRisk,
        deadlineAt: new Date(startedAt.getTime() + deadlineMs),
        createdAt: startedAt,
        attempts: context.task.attempts,
        attemptToken: context.task.attempts + 1,
        evidenceRequired: contract.evidenceRequired,
      });
      const result = wrapWorkerResult({
        task: context.task,
        workerId: route.workerId,
        envelope,
        dependencyResults: context.dependencyResults,
      });
      const verification = verifier.verify(context.task, result);
      if (!verification.verified) {
        throw new Error(`worker_result_verification_failed:${verification.reason}`);
      }
      return result;
    };
    handlers.set(taskType, handler);
  }
  return handlers;
}
