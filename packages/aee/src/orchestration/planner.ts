import {
  AEE_WORKER_CAPABILITIES,
  assertAeeTaskGraph,
  type AeeObjectiveRecord,
  type AeePlannedTask,
  type AeeTaskVerificationPolicy,
  type AeeWorkerCapability,
  type AeeWorkerRisk,
} from "@axyron/aee-contracts";
import { findAeeTaskRoute } from "./task-routing.ts";

export class AeePlannerError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`aee_planner_${code}`);
    this.name = "AeePlannerError";
    this.code = code;
  }
}

export interface AeeObjectivePlanner {
  plan(objective: AeeObjectiveRecord): AeePlannedTask[];
}

interface StepSpec {
  key: string;
  type: string;
  title: string;
  capabilities: readonly AeeWorkerCapability[];
  risk: AeeWorkerRisk;
  dependsOnKeys: readonly string[];
  preferredWorkerId?: string | null;
  payload?: Record<string, unknown>;
  verification?: Partial<AeeTaskVerificationPolicy>;
}

const RISK_RANK: Record<AeeWorkerRisk, number> = {
  read_only: 0,
  proposal: 1,
  controlled_write: 2,
};

const DEFAULT_CAPABILITIES: readonly AeeWorkerCapability[] = ["aee:read", "aee:analyze"];

function isCapability(value: unknown): value is AeeWorkerCapability {
  return typeof value === "string"
    && (AEE_WORKER_CAPABILITIES as readonly string[]).includes(value);
}

function isRisk(value: unknown): value is AeeWorkerRisk {
  return value === "read_only" || value === "proposal" || value === "controlled_write";
}

export function defaultVerificationPolicy(
  risk: AeeWorkerRisk,
  overrides: Partial<AeeTaskVerificationPolicy> = {},
): AeeTaskVerificationPolicy {
  const base: AeeTaskVerificationPolicy = {
    required: true,
    independentReview: risk === "controlled_write",
    requiredResultFields: ["ok", "checks"],
    maxRetries: risk === "controlled_write" ? 1 : 2,
  };
  const merged: AeeTaskVerificationPolicy = { ...base, ...overrides };
  if (typeof merged.required !== "boolean" || typeof merged.independentReview !== "boolean"
    || !Array.isArray(merged.requiredResultFields)
    || merged.requiredResultFields.some((field) => typeof field !== "string" || !field.trim())
    || !Number.isSafeInteger(merged.maxRetries) || merged.maxRetries < 0 || merged.maxRetries > 10) {
    throw new AeePlannerError("invalid_verification_policy");
  }
  return {
    required: merged.required,
    independentReview: merged.independentReview,
    requiredResultFields: [...merged.requiredResultFields],
    maxRetries: merged.maxRetries,
  };
}

function verificationTask(
  objective: AeeObjectiveRecord,
  key: string,
  targetKeys: readonly string[],
  preferredWorkerId = "worker-30",
): StepSpec {
  return {
    key,
    type: "result_verification",
    title: "Independent result verification",
    capabilities: ["aee:read", "aee:evaluate"],
    risk: "read_only",
    dependsOnKeys: targetKeys,
    preferredWorkerId,
    payload: { reviewOf: targetKeys.map((target) => taskIdFor(objective.id, target)) },
    verification: {
      required: true,
      independentReview: false,
      requiredResultFields: ["ok", "checks", "verifiedTaskId", "recomputedHash"],
      maxRetries: 1,
    },
  };
}

function step(
  key: string,
  type: string,
  title: string,
  capabilities: readonly AeeWorkerCapability[],
  dependsOnKeys: readonly string[] = [],
  risk: AeeWorkerRisk = "read_only",
  extras: Partial<StepSpec> = {},
): StepSpec {
  const route = findAeeTaskRoute(type);
  return {
    key,
    type,
    title,
    capabilities,
    risk,
    dependsOnKeys,
    ...(route && extras.preferredWorkerId === undefined
      ? { preferredWorkerId: route.workerId }
      : {}),
    ...extras,
  };
}

function taskIdFor(objectiveId: string, key: string): string {
  const safeKey = key.trim().replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
  if (!safeKey) throw new AeePlannerError("invalid_step_key");
  return `${objectiveId}:${safeKey}`;
}

const TEMPLATE_KEYWORDS: Readonly<Record<string, readonly string[]>> = {
  security: ["security", "seguridad", "vulnerab", "cve", "threat", "mitre", "attack", "audit"],
  research: ["research", "investig", "source", "fuente", "synthesis", "knowledge"],
  evaluation: ["evaluation", "evaluación", "benchmark", "quality", "regression", "metric"],
  learning: ["learning", "aprendizaje", "curriculum", "dataset", "training data"],
  training: ["training", "entrenamiento", "checkpoint", "gpu", "telemetry"],
  experimentation: ["experiment", "experimento", "protocol", "hypothesis"],
  recovery: ["recovery", "recuperación", "incident", "failure", "restore"],
  evolution: ["optimization", "optimización", "evolution", "evolución", "architecture", "code quality"],
};

function detectTemplate(objective: AeeObjectiveRecord): string {
  const haystack = `${objective.kind} ${objective.title} ${objective.description}`.toLowerCase();
  let best = "generic";
  let bestScore = 0;
  for (const [template, keywords] of Object.entries(TEMPLATE_KEYWORDS)) {
    const score = keywords.reduce((total, keyword) => total + (haystack.includes(keyword) ? 1 : 0), 0);
    if (score > bestScore) {
      best = template;
      bestScore = score;
    }
  }
  return best;
}

function templateSteps(template: string, objective: AeeObjectiveRecord): StepSpec[] {
  switch (template) {
    case "security":
      return [
        step("scan", "security_audit", "Audit declared attack surface", ["aee:read", "aee:security_audit"]),
        step("triage", "vulnerability_triage", "Triage declared findings", ["aee:read", "aee:security_audit"], ["scan"]),
        step("defense", "defense_planning", "Propose bounded defenses", ["aee:read", "aee:security_audit", "aee:plan"], ["triage"], "proposal"),
        verificationTask(objective, "verify", ["scan", "triage", "defense"]),
      ];
    case "research":
      return [
        step("collect", "source_research", "Collect declared sources", ["aee:read", "aee:research"]),
        step("analyze", "technical_analysis", "Analyze collected evidence", ["aee:read", "aee:research", "aee:analyze"], ["collect"]),
        step("evaluate", "quality_evaluation", "Evaluate evidence quality", ["aee:read", "aee:evaluate"], ["analyze"]),
        verificationTask(objective, "verify", ["analyze", "evaluate"]),
      ];
    case "evaluation":
      return [
        step("benchmark", "benchmark_measurement", "Validate declared measurements", ["aee:read", "aee:evaluate"]),
        step("quality", "quality_evaluation", "Evaluate acceptance criteria", ["aee:read", "aee:evaluate", "aee:analyze"], ["benchmark"]),
        step("regression", "regression_check", "Compare candidate against baseline", ["aee:read", "aee:evaluate", "aee:test"], ["benchmark"]),
        verificationTask(objective, "verify", ["quality", "regression"]),
      ];
    case "learning":
      return [
        step("analyze", "learning_analysis", "Analyze learning outcomes", ["aee:read", "aee:analyze", "aee:evaluate"]),
        step("curate", "data_curation", "Validate declared dataset provenance", ["aee:read", "aee:training:prepare"], ["analyze"]),
        step("plan", "learning_plan", "Produce bounded learning plan", ["aee:read", "aee:plan", "aee:analyze"], ["curate"]),
        verificationTask(objective, "verify", ["analyze", "curate", "plan"]),
      ];
    case "training":
      return [
        step("readiness", "training_readiness", "Check declared training readiness", ["aee:read", "aee:training:prepare", "aee:plan"]),
        step("telemetry", "training_telemetry_review", "Review declared telemetry", ["aee:read", "aee:training:monitor", "aee:analyze"], ["readiness"]),
        verificationTask(objective, "verify", ["readiness", "telemetry"]),
      ];
    case "experimentation":
      return [
        step("design", "experiment_design", "Design experiment protocol", ["aee:read", "aee:plan", "aee:evaluate"]),
        step("readiness", "experiment_readiness", "Check experiment readiness", ["aee:read", "aee:evaluate"], ["design"]),
        step("analyze", "experiment_analysis", "Analyze declared results", ["aee:read", "aee:evaluate", "aee:analyze"], ["readiness"]),
        verificationTask(objective, "verify", ["analyze"]),
      ];
    case "recovery":
      return [
        step("diagnose", "recovery_diagnosis", "Diagnose declared failure", ["aee:read", "aee:analyze"]),
        step("plan", "recovery_planning", "Produce bounded recovery plan", ["aee:read", "aee:analyze"], ["diagnose"], "proposal"),
        verificationTask(objective, "verify", ["diagnose", "plan"]),
      ];
    case "evolution":
      return [
        step("review", "code_review", "Review declared changes", ["aee:read", "aee:code_review"]),
        step("tests", "test_planning", "Plan regression tests", ["aee:read", "aee:test"], ["review"]),
        step("architecture", "architecture_review", "Review architecture impact", ["aee:read", "aee:analyze", "aee:code_review"], ["review"]),
        verificationTask(objective, "verify", ["tests", "architecture"]),
      ];
    default:
      return [
        step("analyze", "objective_analysis", "Analyze objective and constraints", ["aee:read", "aee:analyze"]),
        step("plan", "dependency_planning", "Produce dependency plan", ["aee:read", "aee:plan"], ["analyze"]),
        step("evaluate", "quality_evaluation", "Evaluate plan quality", ["aee:read", "aee:evaluate", "aee:analyze"], ["plan"]),
        verificationTask(objective, "verify", ["analyze", "plan", "evaluate"]),
      ];
  }
}

function explicitSteps(objective: AeeObjectiveRecord, raw: unknown): StepSpec[] | null {
  if (raw === undefined) return null;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 60) {
    throw new AeePlannerError("invalid_steps");
  }
  const specs: StepSpec[] = [];
  const keys = new Set<string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      throw new AeePlannerError("invalid_steps");
    }
    const record = entry as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key.trim() : "";
    if (!key || key.length > 80 || keys.has(key)) throw new AeePlannerError("invalid_step_key");
    keys.add(key);
    const type = typeof record.type === "string" ? record.type.trim() : "objective_analysis";
    const route = findAeeTaskRoute(type);
    const title = typeof record.title === "string" && record.title.trim()
      ? record.title.trim().slice(0, 200)
      : `${key} step`;
    const capabilitiesRaw = record.requiredCapabilities ?? record.capabilities ?? DEFAULT_CAPABILITIES;
    if (!Array.isArray(capabilitiesRaw) || capabilitiesRaw.length === 0
      || capabilitiesRaw.some((capability) => !isCapability(capability))) {
      throw new AeePlannerError("invalid_step_capabilities");
    }
    const risk = record.risk === undefined ? "read_only" : record.risk;
    if (!isRisk(risk)) throw new AeePlannerError("invalid_step_risk");
    const dependsOnKeysRaw = record.dependsOn ?? [];
    if (!Array.isArray(dependsOnKeysRaw) || dependsOnKeysRaw.some((dependency) => typeof dependency !== "string")) {
      throw new AeePlannerError("invalid_step_dependencies");
    }
    const payload = record.payload === undefined
      ? {}
      : record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)
        ? record.payload as Record<string, unknown>
        : (() => { throw new AeePlannerError("invalid_step_payload"); })();
    specs.push({
      key,
      type,
      title,
      capabilities: [...(capabilitiesRaw as AeeWorkerCapability[])],
      risk,
      dependsOnKeys: [...(dependsOnKeysRaw as string[])],
      preferredWorkerId: typeof record.preferredWorkerId === "string"
        ? record.preferredWorkerId
        : route?.workerId ?? null,
      payload,
      verification: record.verification && typeof record.verification === "object"
        ? record.verification as Partial<AeeTaskVerificationPolicy>
        : undefined,
    });
  }
  for (const spec of specs) {
    for (const dependency of spec.dependsOnKeys) {
      if (!keys.has(dependency)) throw new AeePlannerError("unknown_step_dependency");
    }
  }
  const independentReview = objective.metadata.independentReview === true
    || specs.some((spec) => spec.verification?.independentReview === true || spec.risk === "controlled_write");
  if (independentReview && !specs.some((spec) => spec.type === "result_verification")) {
    const dependedOn = new Set(specs.flatMap((spec) => [...spec.dependsOnKeys]));
    const leaves = specs.filter((spec) => !dependedOn.has(spec.key)).map((spec) => spec.key);
    specs.push(verificationTask(objective, "verify", leaves, "worker-30"));
  }
  return specs;
}

/**
 * Deterministic rule-based planner. It decomposes an objective into a validated
 * DAG using the approved ten-team capability catalogue. It never calls an
 * external model and never grants capabilities beyond the declared catalogue.
 */
export class AeeRuleBasedPlanner implements AeeObjectivePlanner {
  plan(objective: AeeObjectiveRecord): AeePlannedTask[] {
    if (!objective.id.trim()) throw new AeePlannerError("invalid_objective_id");
    const explicit = explicitSteps(objective, objective.metadata.steps);
    const specs = explicit ?? templateSteps(detectTemplate(objective), objective);
    const planned: AeePlannedTask[] = specs.map((spec, index) => ({
      id: taskIdFor(objective.id, spec.key),
      objectiveId: objective.id,
      key: spec.key,
      type: spec.type,
      title: spec.title,
      requiredCapabilities: Object.freeze([...spec.capabilities]) as readonly AeeWorkerCapability[],
      risk: spec.risk,
      priority: Math.min(100, objective.priority + Math.max(0, specs.length - index - 1)),
      dependsOn: Object.freeze(spec.dependsOnKeys.map((key) => taskIdFor(objective.id, key))),
      payload: { ...spec.payload },
      verification: defaultVerificationPolicy(spec.risk, spec.verification),
      preferredWorkerId: spec.preferredWorkerId ?? null,
    }));
    assertAeeTaskGraph(planned);
    return planned;
  }
}

export function plannedTaskRiskRank(task: { risk: AeeWorkerRisk }): number {
  return RISK_RANK[task.risk];
}
