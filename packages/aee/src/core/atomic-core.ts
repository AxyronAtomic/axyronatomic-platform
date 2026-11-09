import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { aeeCoreState, aeeEngineRuns, aeeEvents, aeePolicyDecisions, auditLog } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import { evaluatePolicyGates, overallGateResult } from "../policies/gates.ts";
import type { AeeActionRequest, AeeEngineDescriptor, AeeMode } from "../types.ts";

const CORE_ID = "axyron-aee-core";
export const AEE_ENGINES: AeeEngineDescriptor[] = [
  { id: "atomic_core", name: "Atomic Core", status: "base_local", notes: "Coordina motores, estado y gates. Sin ejecución real de infra/modelo." },
  { id: "memory", name: "Memory Engine", status: "planned", notes: "Memoria/versionado planificado; usa trazabilidad local base." },
  { id: "learning", name: "Learning Engine", status: "planned", notes: "Aprendizaje gobernado planificado; sin autoaprendizaje real." },
  { id: "research", name: "Research Engine", status: "planned", notes: "Investigación/ingesta controlada planificada; sin crawling/publicación." },
  { id: "optimization", name: "Optimization Engine", status: "planned", notes: "Propuestas optimización planificadas; sin mutación automática." },
  { id: "training", name: "Training Engine", status: "planned", integratesGpuBridge: true, notes: "Integración futura con GPU Bridge; sin entrenamiento real en FASE 1." },
  { id: "experiment", name: "Experiment Engine", status: "planned", integratesGpuBridge: true, notes: "Coordinación con experimentos/jobs GPU Bridge; sin duplicación." },
  { id: "evaluation", name: "Evaluation Engine", status: "planned", notes: "Evaluación/métricas/gates planificada; sin benchmarks inventados." },
  { id: "evolution", name: "Evolution Engine", status: "planned", notes: "Promoción/versionado gobernado planificado; no autónoma en prod." },
  { id: "recovery", name: "Recovery Engine", status: "planned", integratesGpuBridge: true, notes: "Integración futura con recovery GPU Bridge; sin acciones infra reales." },
];

export function ensureCoreState(db: AppDb) {
  const existing = db.select().from(aeeCoreState).where(eq(aeeCoreState.id, CORE_ID)).get();
  if (existing) return existing;
  const now = new Date();
  const row = { id: CORE_ID, mode: "guarded" as AeeMode, status: "idle" as const, version: "aee-f1-base", policyProfile: "immutable-local-dev", lastDecisionAt: null, metaJson: JSON.stringify({ realTraining:false, realDeploy:false, realPublish:false, validation:"local_only" }), createdAt: now, updatedAt: now };
  db.insert(aeeCoreState).values(row).run();
  db.insert(aeeEvents).values({ id: randomUUID(), kind: "core.initialized", severity: "info", actor: "system", entityType: "aee_core", entityId: CORE_ID, payloadJson: JSON.stringify({ mode: row.mode }), createdAt: now }).run();
  return db.select().from(aeeCoreState).where(eq(aeeCoreState.id, CORE_ID)).get()!;
}

export function getSummary(db: AppDb) {
  const core = ensureCoreState(db);
  const runs = db.select().from(aeeEngineRuns).orderBy(desc(aeeEngineRuns.createdAt)).limit(20).all();
  const events = db.select().from(aeeEvents).orderBy(desc(aeeEvents.createdAt)).limit(20).all();
  const decisions = db.select().from(aeePolicyDecisions).orderBy(desc(aeePolicyDecisions.createdAt)).limit(20).all();
  return { ok: true, core, engines: AEE_ENGINES, runs, events, decisions, statusLabel: "IMPLEMENTADO BASE LOCAL / NO VALIDADO EN SERVICIO REAL", realSideEffects: false };
}

export function setCoreMode(db: AppDb, actorUserId: string, mode: AeeMode, policyProfile = "immutable-local-dev") {
  ensureCoreState(db);
  const now = new Date();
  db.transaction((tx) => {
    tx.update(aeeCoreState).set({ mode, policyProfile, updatedAt: now }).where(eq(aeeCoreState.id, CORE_ID)).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "core.mode_changed", severity: "info", actor: actorUserId, entityType: "aee_core", entityId: CORE_ID, payloadJson: JSON.stringify({ mode, policyProfile }), createdAt: now }).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId, action: "aee.core.mode_changed", targetType: "aee_core", targetId: CORE_ID, metaJson: JSON.stringify({ mode }), createdAt: now }).run();
  });
  return ensureCoreState(db);
}

export function coordinateAction(db: AppDb, req: AeeActionRequest) {
  const core = ensureCoreState(db);
  if (core.mode === "disabled") throw new Error("aee_core_disabled");
  const decisions = evaluatePolicyGates(req);
  const overall = overallGateResult(decisions);
  const runStatus = overall === "block" ? "blocked" : overall === "approval_required" ? "approval_required" : "simulated_local";
  const now = new Date();
  const runId = randomUUID();
  db.transaction((tx) => {
    tx.update(aeeCoreState).set({ status: "coordinating", lastDecisionAt: now, updatedAt: now }).where(eq(aeeCoreState.id, CORE_ID)).run();
    tx.insert(aeeEngineRuns).values({ id: runId, engine: req.engine, action: req.action, status: runStatus, requestedBy: req.requestedBy, inputJson: JSON.stringify(req.payload || {}), outputJson: JSON.stringify({ overall, localOnly: true, realSideEffects: false, integration: req.engine === "training" || req.engine === "experiment" ? "gpu_bridge_boundary_not_executed" : "none" }), policyResult: overall, createdAt: now, updatedAt: now }).run();
    for (const d of decisions) tx.insert(aeePolicyDecisions).values({ id: randomUUID(), subjectType: "aee_run", subjectId: runId, gate: d.gate, result: d.result, reason: d.reason, immutable: d.immutable, metaJson: JSON.stringify({ engine: req.engine, action: req.action }), createdAt: now }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "core.action_coordinated", severity: overall === "block" ? "warn" : "info", actor: req.requestedBy, entityType: "aee_run", entityId: runId, payloadJson: JSON.stringify({ engine: req.engine, action: req.action, overall }), createdAt: now }).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId: req.requestedBy, action: "aee.core.coordinate_action", targetType: "aee_run", targetId: runId, metaJson: JSON.stringify({ engine: req.engine, action: req.action, overall }), createdAt: now }).run();
    tx.update(aeeCoreState).set({ status: overall === "block" ? "blocked" : "idle", updatedAt: new Date() }).where(eq(aeeCoreState.id, CORE_ID)).run();
  });
  return { ok: overall !== "block", runId, status: runStatus, overall, decisions, note: "Coordinación local registrada. No se ejecutaron efectos reales (entrenamiento/deploy/publicación/datos productivos)." };
}
