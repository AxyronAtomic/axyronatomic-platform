import { randomUUID } from "node:crypto";
import type {
  AeeUnitOfWorkFactory,
  CoreStateRecord,
  AeeEventRecord,
  AuditLogRecord,
  EngineRunRecord,
  PolicyDecisionRecord,
} from "@axyron/aee-contracts";
import { evaluatePolicyGates, overallGateResult } from "../policies/gates.ts";
import type { AeeActionRequest, AeeMode } from "../types.ts";
import { AEE_ENGINES } from "../engines/registry.ts";

const CORE_ID = "axyron-aee-core";
const CORE_VERSION = "aee-f12-base-local";
const POLICY_PROFILE = "immutable-local-dev";

function initialCoreState(now: Date): CoreStateRecord {
  return {
    id: CORE_ID,
    mode: "guarded",
    status: "idle",
    version: CORE_VERSION,
    policyProfile: POLICY_PROFILE,
    lastDecisionAt: null,
    meta: {
      realTraining: false,
      realDeploy: false,
      realPublish: false,
      productionPromotion: false,
      validation: "local_only",
    },
    createdAt: now,
    updatedAt: now,
  };
}

async function ensureCoreStateInTransaction(
  uow: Parameters<Parameters<AeeUnitOfWorkFactory["withTransaction"]>[0]>[0],
  now: Date,
): Promise<{ core: CoreStateRecord; initialized: boolean }> {
  const existing = await uow.coreState.get(CORE_ID);
  if (existing) return { core: existing, initialized: false };

  const core = await uow.coreState.initializeIfAbsent(initialCoreState(now));
  await uow.events.append({
    id: randomUUID(),
    kind: "core.initialized",
    severity: "info",
    actor: "system",
    entityType: "aee_core",
    entityId: CORE_ID,
    payload: { mode: core.mode },
    createdAt: now,
  });
  return { core, initialized: true };
}

export async function ensureCoreState(factory: AeeUnitOfWorkFactory): Promise<CoreStateRecord> {
  return factory.withTransaction(async (uow) => {
    const { core } = await ensureCoreStateInTransaction(uow, new Date());
    return core;
  });
}

export async function setCoreMode(
  factory: AeeUnitOfWorkFactory,
  actorUserId: string,
  mode: AeeMode,
  policyProfile = POLICY_PROFILE,
): Promise<CoreStateRecord> {
  return factory.withTransaction(async (uow) => {
    const now = new Date();
    const { core } = await ensureCoreStateInTransaction(uow, now);
    const updated = await uow.coreState.updateGuarded({
      id: CORE_ID,
      expectedUpdatedAt: core.updatedAt,
      patch: { mode, status: core.status, policyProfile, lastDecisionAt: core.lastDecisionAt, meta: core.meta, updatedAt: now },
    });

    const event: AeeEventRecord = {
      id: randomUUID(), kind: "core.mode_changed", severity: "info", actor: actorUserId,
      entityType: "aee_core", entityId: CORE_ID, payload: { mode, policyProfile }, createdAt: now,
    };
    const audit: AuditLogRecord = {
      id: randomUUID(), actorUserId, action: "aee.core.mode_changed",
      targetType: "aee_core", targetId: CORE_ID, meta: { mode }, createdAt: now,
    };
    await uow.events.append(event);
    await uow.audit.append(audit);
    return updated;
  });
}

export async function coordinateAction(
  factory: AeeUnitOfWorkFactory,
  req: AeeActionRequest,
) {
  return factory.withTransaction(async (uow) => {
    const now = new Date();
    const { core } = await ensureCoreStateInTransaction(uow, now);
    if (core.mode === "disabled") throw new Error("aee_core_disabled");

    const decisions = evaluatePolicyGates(req);
    const overall = overallGateResult(decisions);
    const status: EngineRunRecord["status"] = overall === "block"
      ? "blocked"
      : overall === "approval_required" ? "approval_required" : "simulated_local";
    const runId = randomUUID();
    const meta = { engine: req.engine, action: req.action };

    const run: EngineRunRecord = {
      id: runId,
      engine: req.engine,
      action: req.action,
      status,
      requestedBy: req.requestedBy,
      input: req.payload ?? {},
      output: { overall, localOnly: true, realSideEffects: false, integration: "not_attached_to_contract_service" },
      error: null,
      policyResult: overall,
      linkedGpuBridgeJobId: null,
      createdAt: now,
      updatedAt: now,
    };
    await uow.runs.append(run);

    for (const decision of decisions) {
      const record: PolicyDecisionRecord = {
        id: randomUUID(),
        subjectType: "aee_run",
        subjectId: runId,
        gate: decision.gate,
        result: decision.result,
        reason: decision.reason,
        immutable: decision.immutable,
        meta,
        createdAt: now,
      };
      await uow.policyDecisions.append(record);
    }

    await uow.events.append({
      id: randomUUID(),
      kind: "core.action_coordinated",
      severity: overall === "block" ? "warn" : "info",
      actor: req.requestedBy,
      entityType: "aee_run",
      entityId: runId,
      payload: { ...meta, overall },
      createdAt: now,
    });
    await uow.audit.append({
      id: randomUUID(),
      actorUserId: req.requestedBy,
      action: "aee.core.coordinate_action",
      targetType: "aee_run",
      targetId: runId,
      meta: { ...meta, overall },
      createdAt: now,
    });

    await uow.coreState.updateGuarded({
      id: CORE_ID,
      expectedUpdatedAt: core.updatedAt,
      patch: {
        mode: core.mode,
        status: overall === "block" ? "blocked" : "idle",
        policyProfile: core.policyProfile,
        lastDecisionAt: now,
        meta: core.meta,
        updatedAt: now,
      },
    });

    return {
      ok: overall !== "block",
      runId,
      status,
      overall,
      decisions,
      integration: "not_attached_to_contract_service",
      note: "Coordinación local registrada. No se ejecutaron efectos reales.",
    };
  });
}

export async function getSummary(factory: AeeUnitOfWorkFactory) {
  return factory.withTransaction(async (uow) => {
    const { core } = await ensureCoreStateInTransaction(uow, new Date());
    const [runs, events, decisions] = await Promise.all([
      uow.runs.list({ limit: 20 }),
      uow.events.list({ limit: 20 }),
      uow.policyDecisions.list({ limit: 20 }),
    ]);
    return {
      ok: true,
      core,
      engines: AEE_ENGINES,
      runs: runs.items,
      events: events.items,
      decisions: decisions.items,
      statusLabel: "PERSISTENCIA CONTRACTUAL LOCAL / VALIDACIÓN DE SERVICIO REAL PENDIENTE / NO LISTO PARA PROMOCIÓN AUTOMÁTICA",
      realSideEffects: false,
    };
  });
}
