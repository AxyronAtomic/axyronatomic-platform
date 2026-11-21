import { Hono } from "hono";
import type { Authed } from "../middleware/auth.ts";
import { getDb } from "../lib/state.ts";
import {
  coordinateAction, createEvaluation, createEvolutionVersion, createOptimizationProposal, createRecoveryRecord, createResearchItem, createTrainingProposal,
  getSummary, inspectGpuBridgeBoundary, listEvaluations, listEvolutionVersions, listMemory, listOptimizationProposals, listPromotionRequests, listRecoveryRecords,
  listResearchItems, listTrainingProposals, putMemory, requestPromotion, setCoreMode,
} from "@axyron/aee";

export const aee = new Hono<Authed>();
// SECURITY: legacy non-governed AEE routes are permanently disabled. They must
// never be mounted; all AEE operations must flow through governed contracts and
// /api/aee/governance with central authorization and evidence controls.
aee.use("*", (_c, _next) => {
  return Promise.resolve(new Response(JSON.stringify({ ok: false, error: "legacy_aee_route_disabled" }), {
    status: 410,
    headers: { "content-type": "application/json" },
  }));
});
