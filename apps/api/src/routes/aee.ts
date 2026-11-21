import { Hono } from "hono";
import { z } from "zod/v3";
import type { Authed } from "../middleware/auth.ts";
import { requireAdmin, requireAuth } from "../middleware/auth.ts";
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
aee.use("*", requireAuth, requireAdmin);

aee.get("/summary", (c) => c.json(getSummary(getDb())));
aee.post("/core/state", async (c) => { const user = c.get("user"); const body = z.object({ mode: z.enum(["disabled","advisory","guarded"]), policyProfile: z.string().min(3).max(80).optional() }).parse(await c.req.json()); return c.json({ ok: true, core: setCoreMode(getDb(), user.id, body.mode, body.policyProfile) }); });
aee.post("/core/actions", async (c) => { const user = c.get("user"); const body = z.object({ engine: z.enum(["atomic_core","memory","learning","research","optimization","training","experiment","evaluation","evolution","recovery"]), action: z.string().min(2).max(80).regex(/^[a-zA-Z0-9._:-]+$/), payload: z.record(z.unknown()).optional() }).parse(await c.req.json()); try { return c.json(coordinateAction(getDb(), { ...body, requestedBy: user.id, dryRun: true })); } catch (e) { return c.json({ ok:false, error:"invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400); } });

aee.get("/memory", (c) => { const q = c.req.query(); return c.json({ ok:true, ...listMemory(getDb(), { namespace:q.namespace, kind:q.kind, key:q.key, limit:q.limit?Number(q.limit):undefined }) }); });
aee.post("/memory", async (c) => { const user = c.get("user"); const body = z.object({ namespace:z.string().min(1).max(64), kind:z.string().min(1).max(64), key:z.string().min(1).max(128), content:z.unknown(), tags:z.array(z.string()).optional(), source:z.string().optional() }).parse(await c.req.json()); return c.json({ ok:true, ...putMemory(getDb(), user.id, {namespace:body.namespace,kind:body.kind,key:body.key,content:body.content,tags:body.tags,source:body.source}) }); });

aee.get("/evaluations", (c) => c.json({ ok:true, items:listEvaluations(getDb()) }));
aee.post("/evaluations", async (c) => { const user=c.get("user"); const body=z.object({ subjectType:z.string(), subjectId:z.string(), suite:z.string(), score:z.number().int().min(0).max(100).optional(), metrics:z.record(z.unknown()).optional() }).parse(await c.req.json()); return c.json({ ok:true, ...createEvaluation(getDb(), user.id, body) }); });

aee.get("/research", (c) => c.json({ ok:true, items:listResearchItems(getDb()) }));
aee.post("/research", async (c) => { const user=c.get("user"); const body=z.object({ sourceType:z.string(), title:z.string(), uri:z.string().url().optional(), summary:z.string().optional(), payload:z.unknown().optional() }).parse(await c.req.json()); return c.json({ ok:true, ...createResearchItem(getDb(), user.id, body) }); });

aee.get("/optimizations", (c) => c.json({ ok:true, items:listOptimizationProposals(getDb()) }));
aee.post("/optimizations", async (c) => { const user=c.get("user"); const body=z.object({ targetType:z.string(), targetId:z.string().optional(), proposal:z.unknown(), risk:z.string().optional() }).parse(await c.req.json()); return c.json({ ok:true, ...createOptimizationProposal(getDb(), user.id, {targetType:body.targetType,targetId:body.targetId,proposal:body.proposal,risk:body.risk}) }); });

aee.get("/training-proposals", (c) => c.json({ ok:true, items:listTrainingProposals(getDb()) }));
aee.post("/training-proposals", async (c) => { const user=c.get("user"); const body=z.object({ experimentRef:z.string().optional(), gpuBridgeExperimentId:z.string().optional(), gpuBridgeJobId:z.string().optional(), config:z.unknown() }).parse(await c.req.json()); try { return c.json({ ok:true, ...createTrainingProposal(getDb(), user.id, {experimentRef:body.experimentRef,gpuBridgeExperimentId:body.gpuBridgeExperimentId,gpuBridgeJobId:body.gpuBridgeJobId,config:body.config}) }); } catch (e) { return c.json({ ok:false, error:"invalid_request", ...(c.res.headers.get('x-request-id') ? { requestId: c.res.headers.get('x-request-id') } : {}) }, 400); } });

aee.get("/evolution/versions", (c) => c.json({ ok:true, items:listEvolutionVersions(getDb()) }));
aee.post("/evolution/versions", async (c) => { const user=c.get("user"); const body=z.object({ lineage:z.string(), version:z.string(), parentVersionId:z.string().optional(), artifactHash:z.string().optional(), manifest:z.unknown().optional() }).parse(await c.req.json()); return c.json({ ok:true, ...createEvolutionVersion(getDb(), user.id, body) }); });
aee.get("/evolution/promotions", (c) => c.json({ ok:true, items:listPromotionRequests(getDb()) }));
aee.post("/evolution/promotions", async (c) => { const user=c.get("user"); const body=z.object({ versionId:z.string(), targetEnvironment:z.string().optional() }).parse(await c.req.json()); return c.json({ ok:true, ...requestPromotion(getDb(), user.id, body) }); });

aee.get("/recovery", (c) => c.json({ ok:true, items:listRecoveryRecords(getDb()) }));
aee.post("/recovery", async (c) => { const user=c.get("user"); const body=z.object({ sourceType:z.string(), sourceId:z.string(), diagnosis:z.unknown(), actionPlan:z.unknown().optional() }).parse(await c.req.json()); return c.json({ ok:true, ...createRecoveryRecord(getDb(), user.id, {sourceType:body.sourceType,sourceId:body.sourceId,diagnosis:body.diagnosis,actionPlan:body.actionPlan}) }); });

aee.get("/gpu-bridge/boundary", (c) => c.json(inspectGpuBridgeBoundary(getDb())));
