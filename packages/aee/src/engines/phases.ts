import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { aeeEvaluations, aeeEvents, aeeEvolutionVersions, aeeOptimizationProposals, aeePromotionRequests, aeeRecoveryRecords, aeeResearchItems, aeeTrainingProposals, auditLog, trainingJobs } from "@axyron/db";
import type { AppDb } from "@axyron/db";
import { evaluatePolicyGates, overallGateResult } from "../policies/gates.ts";

function now() { return new Date(); }
function event(db: AppDb, kind: string, actor: string | null, entityType: string, entityId: string, payload: unknown, severity: "info"|"warn"|"error"="info") {
  db.insert(aeeEvents).values({ id: randomUUID(), kind, severity, actor, entityType, entityId, payloadJson: JSON.stringify(payload), createdAt: now() }).run();
}

export function createEvaluation(db: AppDb, actor: string, input: { subjectType: string; subjectId: string; suite: string; metrics?: Record<string, unknown>; score?: number }) {
  const score = input.score ?? (input.metrics && typeof input.metrics.score === "number" ? Number(input.metrics.score) : null);
  const verdict = score == null ? "insufficient_evidence" : score >= 70 ? "pass_local" : "fail_local";
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(aeeEvaluations).values({ id, subjectType: input.subjectType, subjectId: input.subjectId, suite: input.suite, status: "completed_local", score, verdict, metricsJson: JSON.stringify(input.metrics||{}), evidenceJson: JSON.stringify({ local:true, realBenchmark:false }), createdBy: actor, createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "evaluation.created", severity: "info", actor, entityType: "aee_evaluation", entityId: id, payloadJson: JSON.stringify({ verdict, suite: input.suite }), createdAt: now() }).run();
  }); return { id, verdict, score, realBenchmark:false };
}
export function listEvaluations(db: AppDb, limit=30) { return db.select().from(aeeEvaluations).orderBy(desc(aeeEvaluations.createdAt)).limit(limit).all(); }

export function createResearchItem(db: AppDb, actor: string, input: { sourceType: string; title: string; uri?: string; summary?: string; payload?: unknown }) {
  const id = randomUUID();
  const governance = { ingested:true, crawling:false, externalPublish:false, verified:false, localOnly:true };
  db.transaction((tx) => {
    tx.insert(aeeResearchItems).values({ id, sourceType: input.sourceType, title: input.title, uri: input.uri, status: "recorded_local", summary: input.summary, payloadJson: JSON.stringify(input.payload||{}), governanceJson: JSON.stringify(governance), createdBy: actor, createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "research.recorded", severity: "info", actor, entityType: "aee_research_item", entityId: id, payloadJson: JSON.stringify({ sourceType: input.sourceType }), createdAt: now() }).run();
  }); return { id, governance };
}
export function listResearchItems(db: AppDb, limit=30) { return db.select().from(aeeResearchItems).orderBy(desc(aeeResearchItems.createdAt)).limit(limit).all(); }

export function createOptimizationProposal(db: AppDb, actor: string, input: { targetType: string; targetId?: string; proposal: unknown; risk?: string }) {
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(aeeOptimizationProposals).values({ id, targetType: input.targetType, targetId: input.targetId, status: "proposed_local", proposalJson: JSON.stringify(input.proposal), risk: input.risk || "unassessed", createdBy: actor, createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "optimization.proposed", severity: "info", actor, entityType: "aee_optimization", entityId: id, payloadJson: JSON.stringify({ targetType: input.targetType }), createdAt: now() }).run();
  }); return { id, applied:false };
}
export function listOptimizationProposals(db: AppDb, limit=30) { return db.select().from(aeeOptimizationProposals).orderBy(desc(aeeOptimizationProposals.createdAt)).limit(limit).all(); }

export function createTrainingProposal(db: AppDb, actor: string, input: { experimentRef?: string; gpuBridgeExperimentId?: string; gpuBridgeJobId?: string; config: unknown }) {
  if (input.gpuBridgeJobId) {
    const job = db.select().from(trainingJobs).where(eq(trainingJobs.id, input.gpuBridgeJobId)).get();
    if (!job) throw new Error("gpu_bridge_job_not_found");
  }
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(aeeTrainingProposals).values({ id, experimentRef: input.experimentRef, gpuBridgeExperimentId: input.gpuBridgeExperimentId, gpuBridgeJobId: input.gpuBridgeJobId, status: "proposal_only", configJson: JSON.stringify(input.config), approvalState: "approval_required_for_real_execution", createdBy: actor, createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "training.proposal_created", severity: "info", actor, entityType: "aee_training_proposal", entityId: id, payloadJson: JSON.stringify({ gpuBridgeJobId: input.gpuBridgeJobId }), createdAt: now() }).run();
  }); return { id, executesTraining:false, realExecution:false };
}
export function listTrainingProposals(db: AppDb, limit=30) { return db.select().from(aeeTrainingProposals).orderBy(desc(aeeTrainingProposals.createdAt)).limit(limit).all(); }

export function createEvolutionVersion(db: AppDb, actor: string, input: { lineage: string; version: string; parentVersionId?: string; artifactHash?: string; manifest?: unknown }) {
  const id = randomUUID();
  const gates = evaluatePolicyGates({ engine:"evolution", action:"register_version", payload:{}, requestedBy:actor });
  db.transaction((tx) => {
    tx.insert(aeeEvolutionVersions).values({ id, lineage: input.lineage, version: input.version, parentVersionId: input.parentVersionId, status: "candidate_local", artifactHash: input.artifactHash, manifestJson: JSON.stringify(input.manifest||{}), gatesJson: JSON.stringify(gates), createdBy: actor, createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "evolution.version_registered", severity: "info", actor, entityType: "aee_evolution_version", entityId: id, payloadJson: JSON.stringify({ lineage: input.lineage, version: input.version }), createdAt: now() }).run();
  }); return { id, promotable:false };
}
export function listEvolutionVersions(db: AppDb, limit=30) { return db.select().from(aeeEvolutionVersions).orderBy(desc(aeeEvolutionVersions.createdAt)).limit(limit).all(); }

export function requestPromotion(db: AppDb, actor: string, input: { versionId: string; targetEnvironment?: string }) {
  const env = input.targetEnvironment || "production";
  const decisions = evaluatePolicyGates({ engine:"evolution", action: env==="production"?"promote_production":"promote_candidate", payload:{ real: env==="production" }, requestedBy: actor });
  const overall = overallGateResult(decisions);
  const decision = overall === "allow" ? "allowed_local_only" : overall;
  const status = env === "production" ? "blocked_non_production" : "recorded_local";
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(aeePromotionRequests).values({ id, versionId: input.versionId, targetEnvironment: env, status, decision, reasonsJson: JSON.stringify(decisions), requestedBy: actor, createdAt: now() }).run();
    tx.insert(auditLog).values({ id: randomUUID(), actorUserId: actor, action: "aee.evolution.promotion_requested", targetType: "aee_promotion_request", targetId: id, metaJson: JSON.stringify({ env, decision }), createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "evolution.promotion_requested", severity: decision === "block" ? "warn" : "info", actor, entityType: "aee_promotion_request", entityId: id, payloadJson: JSON.stringify({ env, decision }), createdAt: now() }).run();
  });
  return { id, status, decision, decisions, productionPromoted:false };
}
export function listPromotionRequests(db: AppDb, limit=30) { return db.select().from(aeePromotionRequests).orderBy(desc(aeePromotionRequests.createdAt)).limit(limit).all(); }

export function createRecoveryRecord(db: AppDb, actor: string, input: { sourceType: string; sourceId: string; diagnosis: unknown; actionPlan?: unknown }) {
  const id = randomUUID();
  db.transaction((tx) => {
    tx.insert(aeeRecoveryRecords).values({ id, sourceType: input.sourceType, sourceId: input.sourceId, status: "diagnosed_local", diagnosisJson: JSON.stringify(input.diagnosis), actionPlanJson: JSON.stringify(input.actionPlan||{ executed:false, realInfraAction:false }), executed:false, createdAt: now() }).run();
    tx.insert(aeeEvents).values({ id: randomUUID(), kind: "recovery.diagnosed", severity: "info", actor, entityType: "aee_recovery_record", entityId: id, payloadJson: JSON.stringify({ sourceType: input.sourceType, sourceId: input.sourceId }), createdAt: now() }).run();
  }); return { id, executed:false, realInfraAction:false };
}
export function listRecoveryRecords(db: AppDb, limit=30) { return db.select().from(aeeRecoveryRecords).orderBy(desc(aeeRecoveryRecords.createdAt)).limit(limit).all(); }

export function fullPhaseStatus(db: AppDb) {
  return {
    localValidated: true, realServiceValidated: false, realTraining: false, realDeploy: false, realPublish: false, productionPromotion: false,
    counts: {
      evaluations: listEvaluations(db, 1000).length, research: listResearchItems(db, 1000).length, optimizations: listOptimizationProposals(db, 1000).length,
      trainingProposals: listTrainingProposals(db, 1000).length, evolutionVersions: listEvolutionVersions(db, 1000).length, promotions: listPromotionRequests(db, 1000).length, recovery: listRecoveryRecords(db, 1000).length,
    }
  };
}
