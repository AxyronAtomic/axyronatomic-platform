import type {
  AeeObjectiveRecord,
  AeePlanTaskRecord,
} from "@axyron/aee-contracts";
import { hashCanonical } from "../governance/canonical.ts";

export interface AeeTaskExecutionContext {
  objective: AeeObjectiveRecord;
  task: AeePlanTaskRecord;
  dependencyResults: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  now: Date;
  workerId: string;
}

export type AeeTaskHandler = (
  context: AeeTaskExecutionContext,
) => Promise<Readonly<Record<string, unknown>>>;

export type AeeTaskHandlerRegistry = Map<string, AeeTaskHandler>;

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

function numberList(value: unknown): number[] {
  return Array.isArray(value)
    ? value.filter((item): item is number => typeof item === "number" && Number.isFinite(item))
    : [];
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function checks(entries: Record<string, boolean>): Record<string, boolean> {
  return entries;
}

function allChecksPass(value: Record<string, boolean>): boolean {
  return Object.values(value).every(Boolean);
}

function resultEnvelope(input: {
  ok: boolean;
  checks: Record<string, boolean>;
  summary: string;
  findings?: unknown;
  metrics?: Record<string, unknown>;
  proposals?: unknown;
}): Record<string, unknown> {
  return {
    ok: input.ok,
    mode: "deterministic_local",
    summary: input.summary,
    checks: input.checks,
    findings: input.findings ?? [],
    metrics: input.metrics ?? {},
    proposals: input.proposals ?? [],
    producedAt: new Date().toISOString(),
  };
}

function objectiveFacts(objective: AeeObjectiveRecord) {
  const metadata = asRecord(objective.metadata);
  return {
    metadata,
    targets: stringList(metadata.targets),
    sources: stringList(metadata.sources),
    datasets: stringList(metadata.datasets),
    modules: stringList(metadata.modules),
    baseline: asRecord(metadata.baseline),
    candidate: asRecord(metadata.candidate),
    measurements: asRecord(metadata.measurements),
    constraints: stringList(metadata.constraints),
    trainingConfig: asRecord(metadata.trainingConfig),
  };
}

export function createDefaultAeeTaskHandlers(): AeeTaskHandlerRegistry {
  const handlers: AeeTaskHandlerRegistry = new Map();

  handlers.set("objective_analysis", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const check = checks({
      hasTitle: objective.title.trim().length > 0,
      hasDescription: objective.description.trim().length > 0,
      hasActor: objective.actorId.trim().length > 0,
      withinPriorityRange: objective.priority >= 0 && objective.priority <= 100,
      declaresConstraints: facts.constraints.length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Objective and declared constraints analyzed locally.",
      findings: {
        objectiveHash: hashCanonical({ title: objective.title, description: objective.description }),
        constraintCount: facts.constraints.length,
        declaredTargets: facts.targets.length,
        declaredSources: facts.sources.length,
      },
      metrics: {
        descriptionLength: objective.description.length,
        metadataKeys: Object.keys(facts.metadata).sort(),
      },
    });
  });

  handlers.set("dependency_planning", async ({ objective, dependencyResults }) => {
    const analysis = Object.values(dependencyResults)[0];
    const explicitSteps = Array.isArray(asRecord(objective.metadata).steps)
      ? asRecord(objective.metadata).steps as unknown[]
      : [];
    const check = checks({
      upstreamAnalysisPresent: analysis !== undefined,
      upstreamAnalysisOk: analysis?.ok === true,
      hasPlanSteps: explicitSteps.length > 0 || objective.kind.length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Dependency plan derived from the analyzed objective.",
      findings: {
        steps: explicitSteps.length,
        upstreamSummary: analysis?.summary ?? null,
      },
      metrics: { planSize: explicitSteps.length },
    });
  });

  handlers.set("source_research", async ({ objective, task }) => {
    const facts = objectiveFacts(objective);
    const payload = asRecord(task.payload);
    const sources = stringList(payload.sources).length ? stringList(payload.sources) : facts.sources;
    const duplicateCount = sources.length - new Set(sources).size;
    const check = checks({
      sourcesDeclared: sources.length > 0,
      noDuplicateSources: duplicateCount === 0,
      sourcesAreBounded: sources.every((source) => source.length > 0 && source.length <= 2_000),
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared sources validated locally; no external crawling performed.",
      findings: { sources, duplicateCount, scope: "declared_metadata_only" },
      metrics: { sourceCount: sources.length },
    });
  });

  handlers.set("technical_analysis", async ({ dependencyResults }) => {
    const upstream = Object.values(dependencyResults);
    const check = checks({
      upstreamPresent: upstream.length > 0,
      upstreamResultsOk: upstream.every((result) => result.ok === true),
      upstreamCarriesFindings: upstream.every((result) => result.findings !== undefined),
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Upstream evidence analyzed and cross-checked.",
      findings: {
        analyzedResults: upstream.length,
        digests: upstream.map((result) => hashCanonical(result)),
      },
    });
  });

  handlers.set("security_audit", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const textual = `${objective.title} ${objective.description}`.toLowerCase();
    const riskyTerms = ["deploy", "production", "secret", "publish", "gpu", "infra"].filter((term) => textual.includes(term));
    const check = checks({
      targetsDeclared: facts.targets.length > 0,
      targetsBounded: facts.targets.every((target) => target.length > 0 && target.length <= 500),
      noImplicitPrivilegeEscalation: !textual.includes("self-approve") && !textual.includes("bypass"),
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared attack surface audited locally; no active scanning performed.",
      findings: {
        targets: facts.targets,
        sensitiveTerms: riskyTerms,
        scope: "declared_metadata_only",
      },
      metrics: { targetCount: facts.targets.length, sensitiveTermCount: riskyTerms.length },
    });
  });

  handlers.set("vulnerability_triage", async ({ objective, dependencyResults }) => {
    const upstream = Object.values(dependencyResults)[0];
    const severity = asRecord(asRecord(objective.metadata).severity);
    const critical = numberList(severity.critical);
    const high = numberList(severity.high);
    const check = checks({
      auditPresent: upstream !== undefined,
      auditOk: upstream?.ok === true,
      declaredCountsAreNonNegative: [...critical, ...high].every((value) => value >= 0),
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared findings triaged by severity.",
      findings: { critical, high },
      metrics: { critical: critical.length, high: high.length },
    });
  });

  handlers.set("defense_planning", async ({ dependencyResults }) => {
    const upstream = Object.values(dependencyResults)[0];
    const check = checks({
      triagePresent: upstream !== undefined,
      triageOk: upstream?.ok === true,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Bounded defensive proposals generated; human approval required before application.",
      findings: { requiresApproval: true, appliesChanges: false },
      proposals: [
        { action: "review_declared_findings", requiresApproval: true },
        { action: "prepare_mitigation_backlog", requiresApproval: true },
      ],
    });
  });

  handlers.set("benchmark_measurement", async ({ objective, task }) => {
    const facts = objectiveFacts(objective);
    const payload = asRecord(task.payload);
    const measurements = Object.keys(asRecord(payload.measurements)).length ? asRecord(payload.measurements) : facts.measurements;
    const constraints = stringList(payload.constraints).length ? stringList(payload.constraints) : facts.constraints;
    const numeric = Object.entries(measurements)
      .filter(([, value]) => finiteNumber(value) !== null)
      .map(([key, value]) => [key, finiteNumber(value)] as const);
    const check = checks({
      measurementsDeclared: Object.keys(measurements).length > 0,
      measurementsAreFinite: numeric.length === Object.keys(measurements).length,
      hasAcceptanceCriteria: constraints.length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared measurements validated; no benchmark was executed.",
      findings: { measurements: Object.fromEntries(numeric) },
      metrics: { measurementCount: numeric.length },
    });
  });

  handlers.set("quality_evaluation", async ({ objective, dependencyResults }) => {
    const upstream = Object.values(dependencyResults);
    const constraints = objectiveFacts(objective).constraints;
    const passing = upstream.filter((result) => result.ok === true).length;
    const check = checks({
      upstreamPresent: upstream.length > 0,
      allUpstreamPass: upstream.length === passing,
      acceptanceCriteriaDeclared: constraints.length > 0,
    });
    const score = upstream.length === 0 ? 0 : Math.round((passing / upstream.length) * 100);
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Quality evaluated against declared acceptance criteria.",
      findings: { acceptanceCriteria: constraints, upstreamResults: upstream.length, passing },
      metrics: { score },
    });
  });

  handlers.set("regression_check", async ({ objective, task, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const payload = asRecord(task.payload);
    const baseline = Object.keys(asRecord(payload.baseline)).length ? asRecord(payload.baseline) : facts.baseline;
    const candidate = Object.keys(asRecord(payload.candidate)).length ? asRecord(payload.candidate) : facts.candidate;
    const regressions: string[] = [];
    for (const [key, candidateValue] of Object.entries(candidate)) {
      const cv = finiteNumber(candidateValue);
      const bv = finiteNumber(baseline[key]);
      if (cv === null || bv === null) continue;
      if (cv < bv) regressions.push(key);
    }
    const check = checks({
      baselineDeclared: Object.keys(baseline).length > 0,
      candidateDeclared: Object.keys(candidate).length > 0,
      upstreamPresent: Object.values(dependencyResults).length > 0,
      noRegressions: regressions.length === 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Candidate metrics compared against the declared baseline.",
      findings: { regressions, compared: Object.keys(candidate).length },
      metrics: { regressionCount: regressions.length },
    });
  });

  handlers.set("learning_analysis", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const outcomes = asRecord(facts.metadata.outcomes);
    const numeric = Object.values(outcomes).filter((value) => finiteNumber(value) !== null);
    const check = checks({
      outcomesDeclared: Object.keys(outcomes).length > 0,
      outcomesAreFinite: numeric.length === Object.keys(outcomes).length,
      datasetsBounded: facts.datasets.every((dataset) => dataset.length > 0 && dataset.length <= 1_000),
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared learning outcomes analyzed locally.",
      findings: { outcomes },
      metrics: { outcomeCount: numeric.length, datasetCount: facts.datasets.length },
    });
  });

  handlers.set("data_curation", async ({ objective, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const duplicateCount = facts.datasets.length - new Set(facts.datasets).size;
    const check = checks({
      upstreamPresent: Object.values(dependencyResults).length > 0,
      datasetsDeclared: facts.datasets.length > 0,
      noDuplicateDatasets: duplicateCount === 0,
      provenanceDeclared: asRecord(facts.metadata.provenance) !== undefined
        && Object.keys(asRecord(facts.metadata.provenance)).length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared dataset provenance validated; no dataset was downloaded or modified.",
      findings: { datasets: facts.datasets, duplicateCount },
      metrics: { datasetCount: facts.datasets.length },
    });
  });

  handlers.set("learning_plan", async ({ objective, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const check = checks({
      upstreamPresent: Object.values(dependencyResults).length > 0,
      allUpstreamPass: Object.values(dependencyResults).every((result) => result.ok === true),
      hasDatasets: facts.datasets.length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Bounded learning plan produced; no training was started.",
      findings: {
        datasets: facts.datasets,
        steps: ["validate provenance", "freeze dataset split", "request training authorization"],
        startsTraining: false,
      },
    });
  });

  handlers.set("code_review", async ({ objective, task }) => {
    const facts = objectiveFacts(objective);
    const payload = asRecord(task.payload);
    const modules = stringList(payload.modules).length ? stringList(payload.modules) : facts.modules;
    const check = checks({
      modulesDeclared: modules.length > 0,
      modulesBounded: modules.every((name) => name.length > 0 && name.length <= 500),
      noDuplicateModules: modules.length === new Set(modules).size,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared change surface reviewed locally.",
      findings: { modules, reviewScope: "declared_metadata_only" },
      metrics: { moduleCount: modules.length },
    });
  });

  handlers.set("test_planning", async ({ objective, task, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const payload = asRecord(task.payload);
    const modules = stringList(payload.modules).length ? stringList(payload.modules) : facts.modules;
    const check = checks({
      upstreamPresent: Object.values(dependencyResults).length > 0,
      modulesDeclared: modules.length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Regression test plan produced without executing the test suite.",
      findings: {
        tests: modules.map((module) => ({ module, case: "regression_contract" })),
        executesTests: false,
      },
      metrics: { plannedTests: modules.length },
    });
  });

  handlers.set("architecture_review", async ({ objective, task, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const payload = asRecord(task.payload);
    const modules = stringList(payload.modules).length ? stringList(payload.modules) : facts.modules;
    const forbidden = modules.filter((module) => /(^|[/:])secrets?([/:]|$)|production_deploy|model_publish/.test(module));
    const check = checks({
      upstreamPresent: Object.values(dependencyResults).length > 0,
      modulesDeclared: modules.length > 0,
      noForbiddenSurface: forbidden.length === 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared architecture surface reviewed for prohibited operations.",
      findings: { forbidden },
      metrics: { moduleCount: modules.length, forbiddenCount: forbidden.length },
    });
  });

  handlers.set("recovery_diagnosis", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const incident = asRecord(facts.metadata.incident);
    const check = checks({
      incidentDeclared: Object.keys(incident).length > 0,
      causeDeclared: typeof incident.cause === "string" && incident.cause.trim().length > 0,
      scopeDeclared: typeof incident.scope === "string" && incident.scope.trim().length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared incident diagnosed locally; no infrastructure action performed.",
      findings: { incident },
    });
  });

  handlers.set("recovery_planning", async ({ dependencyResults }) => {
    const upstream = Object.values(dependencyResults)[0];
    const check = checks({
      diagnosisPresent: upstream !== undefined,
      diagnosisOk: upstream?.ok === true,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Bounded recovery plan produced; execution requires separate authorization.",
      findings: {
        requiresAuthorization: true,
        executesInfrastructure: false,
        steps: ["confirm diagnosis", "request recovery authorization", "execute approved recovery"],
      },
    });
  });

  handlers.set("training_readiness", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const config = facts.trainingConfig;
    const budget = finiteNumber(config.budgetUsd);
    const blockers: string[] = [];
    if (typeof config.model !== "string" || !config.model.trim()) blockers.push("model_missing");
    if (typeof config.dataset !== "string" || !config.dataset.trim()) blockers.push("dataset_missing");
    if (budget === null || budget < 1 || budget > 25) blockers.push("budget_outside_authorized_ceiling");
    if (typeof config.provider !== "string" || !/gpu\.?ai/i.test(config.provider)) blockers.push("provider_not_gpu_ai");
    const check = checks({
      modelDeclared: typeof config.model === "string" && config.model.trim().length > 0,
      datasetDeclared: typeof config.dataset === "string" && config.dataset.trim().length > 0,
      budgetAuthorized: budget !== null && budget >= 1 && budget <= 25,
      gpuAiProvider: typeof config.provider === "string" && /gpu\.?ai/i.test(config.provider),
      noBlockers: blockers.length === 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Training readiness checked against the authorized GPU.ai boundary.",
      findings: { blockers, startsTraining: false },
      metrics: { budgetUsd: budget },
    });
  });

  handlers.set("training_telemetry_review", async ({ objective, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const telemetry = asRecord(facts.metadata.telemetry);
    const numeric = Object.values(telemetry).filter((value) => finiteNumber(value) !== null);
    const check = checks({
      upstreamPresent: Object.values(dependencyResults).length > 0,
      telemetryDeclared: Object.keys(telemetry).length > 0,
      telemetryIsFinite: numeric.length === Object.keys(telemetry).length,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared telemetry reviewed; no training process was controlled.",
      findings: { telemetry },
      metrics: { telemetryCount: numeric.length },
    });
  });

  handlers.set("experiment_design", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const check = checks({
      hasHypothesis: typeof facts.metadata.hypothesis === "string" && facts.metadata.hypothesis.trim().length > 0,
      hasAcceptanceCriteria: facts.constraints.length > 0,
      hasMeasurements: Object.keys(facts.measurements).length > 0,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Experiment protocol designed from declared inputs.",
      findings: {
        hypothesis: facts.metadata.hypothesis ?? null,
        acceptanceCriteria: facts.constraints,
        measurements: Object.keys(facts.measurements),
      },
    });
  });

  handlers.set("experiment_readiness", async ({ objective, dependencyResults }) => {
    const facts = objectiveFacts(objective);
    const check = checks({
      designPresent: Object.values(dependencyResults).length > 0,
      allUpstreamPass: Object.values(dependencyResults).every((result) => result.ok === true),
      authorizationDeclared: facts.metadata.authorized === true,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Experiment readiness checked; execution remains separately authorized.",
      findings: { startsExperiment: false },
    });
  });

  handlers.set("experiment_analysis", async ({ objective }) => {
    const facts = objectiveFacts(objective);
    const results = asRecord(facts.metadata.results);
    const numeric = Object.values(results).filter((value) => finiteNumber(value) !== null);
    const check = checks({
      resultsDeclared: Object.keys(results).length > 0,
      resultsAreFinite: numeric.length === Object.keys(results).length,
    });
    return resultEnvelope({
      ok: allChecksPass(check),
      checks: check,
      summary: "Declared experiment results analyzed locally.",
      findings: { results },
      metrics: { resultCount: numeric.length },
    });
  });

  handlers.set("result_verification", async ({ task, dependencyResults }) => {
    const reviewOf = stringList(task.payload.reviewOf);
    const verifiedResults: Record<string, string> = {};
    const checksMap: Record<string, boolean> = {
      reviewTargetsDeclared: reviewOf.length > 0,
      allTargetsPresent: reviewOf.every((target) => dependencyResults[target] !== undefined),
      allTargetsOk: reviewOf.every((target) => dependencyResults[target]?.ok === true),
    };
    for (const target of reviewOf) {
      const result = dependencyResults[target];
      if (!result) continue;
      const { resultHash: _storedHash, ...envelope } = result;
      const recomputed = hashCanonical(envelope);
      verifiedResults[target] = recomputed;
      checksMap[`hash_matches_${target}`] = result.resultHash === recomputed;
    }
    const ok = allChecksPass(checksMap);
    return {
      ...resultEnvelope({
        ok,
        checks: checksMap,
        summary: "Independent result verification completed.",
        findings: { verifiedResults, reviewOf },
      }),
      verifiedTaskId: task.id,
      recomputedHash: hashCanonical(verifiedResults),
      targetHashes: verifiedResults,
    };
  });

  handlers.set("memory_record", async ({ objective, task, dependencyResults }) => {
    const content = {
      objectiveId: objective.id,
      taskId: task.id,
      results: Object.fromEntries(
        Object.entries(dependencyResults).map(([id, result]) => [id, hashCanonical(result)]),
      ),
    };
    const checksMap = checks({
      upstreamPresent: Object.keys(dependencyResults).length > 0,
      contentBounded: JSON.stringify(content).length <= 256 * 1024,
    });
    return resultEnvelope({
      ok: allChecksPass(checksMap),
      checks: checksMap,
      summary: "Execution memory envelope prepared; promotion to persistent memory requires approval.",
      findings: {
        namespace: `objective/${objective.id}/memory`,
        key: task.id,
        contentHash: hashCanonical(content),
        autoPromoted: false,
      },
    });
  });

  return handlers;
}

export function assertHandlerRegistry(handlers: AeeTaskHandlerRegistry): void {
  for (const [type, handler] of handlers.entries()) {
    if (!type.trim() || typeof handler !== "function") {
      throw new Error("invalid_task_handler_registry");
    }
  }
}
