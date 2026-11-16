import {
  assertAeeWorkerPayloadSecurity,
  type AeeWorkerEngineId,
  type AeeWorkerRisk,
} from "@axyron/aee-contracts";
import type { AppDb } from "@axyron/db";
import { coordinateAction, getSummary } from "../core/atomic-core.ts";
import {
  createEvaluation,
  createEvolutionVersion,
  createOptimizationProposal,
  createRecoveryRecord,
  createResearchItem,
  createTrainingProposal,
  listEvaluations,
  listEvolutionVersions,
  listOptimizationProposals,
  listRecoveryRecords,
  listResearchItems,
  listTrainingProposals,
} from "../engines/phases.ts";
import { inspectGpuBridgeBoundary } from "../integration/gpu-bridge-boundary.ts";
import { listMemory, putMemory } from "../memory/memory.ts";
import { AEE_WORKERS } from "./registry.ts";
import { getAeeWorkerContract } from "./contracts.ts";

export interface AeeEngineInvocation {
  workerId: string;
  engine: AeeWorkerEngineId;
  operation: string;
  input: Readonly<Record<string, unknown>>;
}

export interface AeeEngineInvocationResult {
  engine: AeeWorkerEngineId;
  operation: string;
  referenceId: string | null;
  output: Readonly<Record<string, unknown>>;
  localOnly: true;
  realSideEffect: false;
}

export interface AeeEngineInvoker {
  invoke(input: AeeEngineInvocation): Promise<AeeEngineInvocationResult>;
  listOperations(): readonly {
    engine: AeeWorkerEngineId;
    operation: string;
    risk: AeeWorkerRisk;
  }[];
}

export interface AeeEngineAdapterOptions {
  db: AppDb;
  /** Human/system actor recorded by legacy engine helpers. Never a worker identity. */
  actorId: string;
  clock?: () => Date;
}

interface OperationDefinition {
  engine: AeeWorkerEngineId;
  risk: AeeWorkerRisk;
  run(input: Readonly<Record<string, unknown>>): Promise<{
    referenceId: string | null;
    output: Readonly<Record<string, unknown>>;
  }>;
}

const RISK_RANK: Record<AeeWorkerRisk, number> = {
  read_only: 0,
  proposal: 1,
  controlled_write: 2,
};

function asString(value: unknown, fallback: string, max = 1_000): string {
  if (typeof value === "string" && value.trim() && value.length <= max) return value;
  return fallback;
}
function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function safeJson(value: unknown): unknown {
  if (value === undefined) return null;
  return value;
}

function workerTeam(workerId: string): string {
  const worker = AEE_WORKERS.find((entry) => entry.id === workerId);
  if (!worker) throw new Error("worker_not_found");
  return worker.team;
}

function scopedNamespace(workerId: string, namespace: unknown): string {
  const base = asString(namespace, "default", 120).replace(/\//g, "_");
  return `workers/${workerTeam(workerId)}/${workerId}/${base}`;
}

/**
 * Real adapter over the ten existing engines. It never reimplements engine
 * logic: every operation delegates to the existing engine helper and then
 * returns a detached, provider-neutral result.
 */
export function createAeeEngineInvoker(options: AeeEngineAdapterOptions): AeeEngineInvoker {
  const { db } = options;
  if (!options.actorId.trim()) throw new Error("invalid_engine_adapter_actor");
  const actorId = options.actorId;

  const operations: Record<string, OperationDefinition> = {
    "atomic_core.inspect": {
      engine: "atomic_core", risk: "read_only",
      async run() {
        const summary = getSummary(db);
        return {
          referenceId: summary.core.id,
          output: {
            core: summary.core,
            engineCount: summary.engines.length,
            engines: summary.engines.map((engine) => ({
              id: engine.id, status: engine.status, name: engine.name,
            })),
            phaseStatus: summary.phaseStatus,
          },
        };
      },
    },
    "atomic_core.coordinate": {
      engine: "atomic_core", risk: "read_only",
      async run(input) {
        const result = coordinateAction(db, {
          engine: "atomic_core",
          action: "inspect_worker_plan",
          payload: asRecord(input.parameters),
          requestedBy: actorId,
        });
        return {
          referenceId: result.runId,
          output: {
            ok: result.ok,
            status: result.status,
            overall: result.overall,
            runId: result.runId,
          },
        };
      },
    },
    "memory.put": {
      engine: "memory", risk: "controlled_write",
      async run(input) {
        const record = putMemory(db, actorId, {
          namespace: scopedNamespace(String(input.workerId), input.namespace),
          kind: asString(input.kind, "worker_note", 80),
          key: asString(input.key, "entry", 200),
          content: safeJson(input.content ?? input.payload ?? input.value),
          source: `aee.worker:${String(input.workerId)}`,
        });
        return {
          referenceId: record.id,
          output: {
            id: record.id,
            version: record.version,
            contentHash: record.contentHash,
            localOnly: true,
          },
        };
      },
    },
    "memory.get": {
      engine: "memory", risk: "read_only",
      async run(input) {
        const listed = listMemory(db, {
          namespace: scopedNamespace(String(input.workerId), input.namespace),
          key: asString(input.key, "", 200),
          limit: 1,
        });
        return {
          referenceId: listed.items[0]?.id ?? null,
          output: {
            found: listed.items.length > 0,
            item: listed.items[0] ?? null,
            localOnly: true,
          },
        };
      },
    },
    "memory.list": {
      engine: "memory", risk: "read_only",
      async run(input) {
        const listed = listMemory(db, {
          namespace: input.namespace === undefined ? undefined : scopedNamespace(String(input.workerId), input.namespace),
          limit: Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100),
        });
        return {
          referenceId: listed.items[0]?.id ?? null,
          output: {
            count: listed.items.length,
            items: listed.items,
            localOnly: true,
            realExternalIndex: listed.realExternalIndex,
          },
        };
      },
    },
    "learning.context": {
      engine: "learning", risk: "read_only",
      async run() {
        const memories = listMemory(db, { limit: 50 });
        const evaluations = listEvaluations(db, 50);
        return {
          referenceId: evaluations[0]?.id ?? memories.items[0]?.id ?? null,
          output: {
            memoryCount: memories.items.length,
            evaluationCount: evaluations.length,
            latestEvaluation: evaluations[0] ?? null,
            localOnly: true,
          },
        };
      },
    },
    "research.record": {
      engine: "research", risk: "proposal",
      async run(input) {
        const record = createResearchItem(db, actorId, {
          sourceType: asString(input.sourceType, "worker_research", 80),
          title: asString(input.title ?? input.topic ?? input.subject, "Worker research record", 500),
          summary: typeof input.summary === "string" ? input.summary : undefined,
          payload: safeJson(input.payload ?? input.parameters),
        });
        return {
          referenceId: record.id,
          output: {
            id: record.id,
            governance: record.governance,
            localOnly: true,
            externalPublish: false,
          },
        };
      },
    },
    "research.list": {
      engine: "research", risk: "read_only",
      async run(input) {
        const items = listResearchItems(db, Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100));
        return {
          referenceId: items[0]?.id ?? null,
          output: { count: items.length, items, localOnly: true },
        };
      },
    },
    "optimization.propose": {
      engine: "optimization", risk: "proposal",
      async run(input) {
        const record = createOptimizationProposal(db, actorId, {
          targetType: asString(input.targetType ?? input.subject, "worker_proposal", 120),
          targetId: typeof input.targetId === "string" ? input.targetId : undefined,
          proposal: safeJson(input.proposal ?? input.parameters ?? input.content),
          risk: asString(input.risk, "unassessed", 40),
        });
        return {
          referenceId: record.id,
          output: { id: record.id, applied: false, requiresApproval: true, localOnly: true },
        };
      },
    },
    "optimization.list": {
      engine: "optimization", risk: "read_only",
      async run(input) {
        const items = listOptimizationProposals(db, Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100));
        return { referenceId: items[0]?.id ?? null, output: { count: items.length, items, localOnly: true } };
      },
    },
    "training.propose": {
      engine: "training", risk: "proposal",
      async run(input) {
        const record = createTrainingProposal(db, actorId, {
          experimentRef: typeof input.experimentRef === "string" ? input.experimentRef : undefined,
          config: safeJson(input.config ?? input.parameters ?? input.content ?? {}),
        });
        return {
          referenceId: record.id,
          output: {
            id: record.id, executesTraining: false, realExecution: false, requiresApproval: true,
          },
        };
      },
    },
    "training.list": {
      engine: "training", risk: "read_only",
      async run(input) {
        const items = listTrainingProposals(db, Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100));
        return { referenceId: items[0]?.id ?? null, output: { count: items.length, items, localOnly: true } };
      },
    },
    "training.inspect_gpu": {
      engine: "training", risk: "read_only",
      async run() {
        const boundary = inspectGpuBridgeBoundary(db);
        return {
          referenceId: boundary.jobs[0]?.id ?? null,
          output: {
            boundary: boundary.boundary,
            executesTraining: boundary.executesTraining,
            counts: boundary.counts,
            localOnly: true,
          },
        };
      },
    },
    "experiment.inspect_gpu": {
      engine: "experiment", risk: "read_only",
      async run() {
        const boundary = inspectGpuBridgeBoundary(db);
        return {
          referenceId: boundary.experiments[0]?.id ?? null,
          output: {
            boundary: boundary.boundary,
            executesTraining: boundary.executesTraining,
            counts: boundary.counts,
            experiments: boundary.experiments,
            localOnly: true,
          },
        };
      },
    },
    "evaluation.record": {
      engine: "evaluation", risk: "proposal",
      async run(input) {
        const metrics = asRecord(input.metrics);
        const record = createEvaluation(db, actorId, {
          subjectType: asString(input.subjectType, "worker_output", 80),
          subjectId: asString(input.subjectId ?? input.subject, "unknown", 200),
          suite: asString(input.suite, "worker_evaluation", 200),
          metrics,
          score: asNumber(input.score),
        });
        return {
          referenceId: record.id,
          output: {
            id: record.id, verdict: record.verdict, score: record.score,
            realBenchmark: false, localOnly: true,
          },
        };
      },
    },
    "evaluation.list": {
      engine: "evaluation", risk: "read_only",
      async run(input) {
        const items = listEvaluations(db, Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100));
        return { referenceId: items[0]?.id ?? null, output: { count: items.length, items, localOnly: true } };
      },
    },
    "evolution.register": {
      engine: "evolution", risk: "proposal",
      async run(input) {
        const record = createEvolutionVersion(db, actorId, {
          lineage: asString(input.lineage, "worker_lineage", 200),
          version: asString(input.version, "candidate", 120),
          parentVersionId: typeof input.parentVersionId === "string" ? input.parentVersionId : undefined,
          manifest: safeJson(input.manifest ?? input.parameters),
        });
        return {
          referenceId: record.id,
          output: { id: record.id, promotable: false, localOnly: true },
        };
      },
    },
    "evolution.list": {
      engine: "evolution", risk: "read_only",
      async run(input) {
        const items = listEvolutionVersions(db, Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100));
        return { referenceId: items[0]?.id ?? null, output: { count: items.length, items, localOnly: true } };
      },
    },
    "recovery.record": {
      engine: "recovery", risk: "proposal",
      async run(input) {
        const record = createRecoveryRecord(db, actorId, {
          sourceType: asString(input.sourceType, "worker_diagnosis", 80),
          sourceId: asString(input.sourceId ?? input.subject, "unknown", 200),
          diagnosis: safeJson(input.diagnosis ?? input.parameters ?? input.observations),
          actionPlan: safeJson(input.actionPlan),
        });
        return {
          referenceId: record.id,
          output: {
            id: record.id, executed: false, realInfraAction: false, localOnly: true,
          },
        };
      },
    },
    "recovery.list": {
      engine: "recovery", risk: "read_only",
      async run(input) {
        const items = listRecoveryRecords(db, Math.min(Math.max(asNumber(input.limit) ?? 20, 1), 100));
        return { referenceId: items[0]?.id ?? null, output: { count: items.length, items, localOnly: true } };
      },
    },
  };

  return {
    listOperations() {
      return Object.entries(operations).map(([operation, definition]) => ({
        engine: definition.engine,
        operation,
        risk: definition.risk,
      }));
    },
    async invoke(input) {
      if (!input || typeof input !== "object") throw new Error("invalid_engine_invocation");
      const contract = getAeeWorkerContract(input.workerId);
      if (!contract) throw new Error("worker_contract_not_found");
      if (!contract.engines.includes(input.engine)) throw new Error("worker_engine_not_allowed");
      const operation = String(input.operation);
      const definition = operations[`${input.engine}.${operation}`] ?? operations[operation];
      if (!definition || definition.engine !== input.engine) {
        throw new Error("engine_operation_not_allowed");
      }
      if (RISK_RANK[definition.risk] > RISK_RANK[contract.risk]) {
        throw new Error("worker_engine_operation_risk_escalation");
      }
      if (!input.input || typeof input.input !== "object" || Array.isArray(input.input)) {
        throw new Error("invalid_engine_operation_input");
      }
      assertAeeWorkerPayloadSecurity(input.input);
      const detached = JSON.parse(JSON.stringify({
        ...input.input,
        workerId: input.workerId,
      })) as Record<string, unknown>;
      const result = await definition.run(detached);
      return {
        engine: input.engine,
        operation: input.operation,
        referenceId: result.referenceId,
        output: result.output,
        localOnly: true,
        realSideEffect: false,
      };
    },
  };
}

/** Ten-engine capability matrix used by discovery and coverage reporting. */
export function engineCoverageFromInvoker(invoker: AeeEngineInvoker): Record<AeeWorkerEngineId, string[]> {
  const result = {
    atomic_core: [], memory: [], learning: [], research: [], optimization: [],
    training: [], experiment: [], evaluation: [], evolution: [], recovery: [],
  } as Record<AeeWorkerEngineId, string[]>;
  for (const operation of invoker.listOperations()) {
    result[operation.engine].push(operation.operation);
  }
  return result;
}
