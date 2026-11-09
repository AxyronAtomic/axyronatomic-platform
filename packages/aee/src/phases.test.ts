import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs"; import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import { createEvaluation, createEvolutionVersion, createOptimizationProposal, createRecoveryRecord, createResearchItem, createTrainingProposal, requestPromotion } from "./engines/phases.ts";
function setup(){ const p=`/tmp/opencode/aee-ph-${randomUUID()}.sqlite`; try{fs.unlinkSync(p)}catch{}; const {db,sqlite}=createDb(p); migrateSchema(sqlite); const adminId=randomUUID(); const now=new Date(); db.insert(users).values({id:adminId,email:`p${adminId}@t.local`,passwordHash:"x",role:"admin",termsAcceptedAt:now,createdAt:now,updatedAt:now}).run(); return {db,sqlite,adminId}; }
test("evaluation records local verdict without real benchmark",()=>{ const {db,sqlite,adminId}=setup(); const r=createEvaluation(db,adminId,{subjectType:"model",subjectId:"m1",suite:"local",score:75}); assert.equal(r.verdict,"pass_local"); assert.equal(r.realBenchmark,false); sqlite.close(); });
test("research is governed local record",()=>{ const {db,sqlite,adminId}=setup(); const r=createResearchItem(db,adminId,{sourceType:"manual",title:"x"}); assert.equal(r.governance.crawling,false); assert.equal(r.governance.localOnly,true); sqlite.close(); });
test("training proposal does not execute",()=>{ const {db,sqlite,adminId}=setup(); const r=createTrainingProposal(db,adminId,{experimentRef:"e",config:{init:"random"}}); assert.equal(r.executesTraining,false); sqlite.close(); });
test("production promotion is blocked",()=>{ const {db,sqlite,adminId}=setup(); const v=createEvolutionVersion(db,adminId,{lineage:"l",version:"v1"}); const r=requestPromotion(db,adminId,{versionId:v.id,targetEnvironment:"production"}); assert.equal(r.productionPromoted,false); assert.match(r.status,/blocked/); sqlite.close(); });
test("recovery record does not execute infra action",()=>{ const {db,sqlite,adminId}=setup(); const r=createRecoveryRecord(db,adminId,{sourceType:"gpu_bridge_job",sourceId:"j",diagnosis:{}}); assert.equal(r.executed,false); assert.equal(r.realInfraAction,false); sqlite.close(); });
