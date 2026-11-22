import test from "node:test";
import assert from "node:assert/strict";
import { AEE_WORKERS, getAeeWorker } from "./registry.ts";
import { isWorkerTeam } from "./worker-definition.ts";
import { AEE_WORKER_TEAMS } from "@axyron/aee-contracts";

test("registers exactly 30 unique worker roles across the ten canonical teams", () => {
  assert.equal(AEE_WORKERS.length, 30);
  assert.equal(new Set(AEE_WORKERS.map((worker) => worker.id)).size, 30);
  assert.deepEqual([...new Set(AEE_WORKERS.map((worker) => worker.team))].sort(), [...AEE_WORKER_TEAMS].sort());
  const counts = Object.fromEntries(AEE_WORKER_TEAMS.map((team) => [
    team, AEE_WORKERS.filter((worker) => worker.team === team).length,
  ]));
  assert.deepEqual(counts, {
    coordination_central_intelligence: 3,
    memory_knowledge: 3,
    research: 3,
    autonomous_learning: 4,
    model_training: 3,
    experimentation: 3,
    evaluation: 3,
    evolution_optimization: 3,
    cybersecurity: 3,
    recovery_audit: 2,
  });
});

test("every worker has an explicit least-privilege profile", () => {
  for (const worker of AEE_WORKERS) {
    assert.ok(worker.specialty.length > 0);
    assert.ok(worker.capabilities.includes("aee:read"));
    assert.deepEqual(worker.prohibited, [
      "infra:mutate", "gpu:provision", "production:deploy", "model:publish",
    ]);
  }
});

test("worker lookup does not synthesize unknown roles", () => {
  assert.equal(getAeeWorker("worker-01")?.name, "Task Planner");
  assert.equal(getAeeWorker("worker-30")?.name, "Independent Auditor");
  assert.equal(getAeeWorker("worker-31"), null);
});

test("accepts legacy persisted team labels while recognizing canonical teams", () => {
  assert.equal(isWorkerTeam("security"), true);
  assert.equal(isWorkerTeam("core_governance"), true);
  assert.equal(isWorkerTeam("cybersecurity"), true);
  assert.equal(isWorkerTeam("unknown_team"), false);
});


test("worker least-privilege definitions are immutable at runtime", () => {
  const worker = AEE_WORKERS[0]!;
  assert.equal(Object.isFrozen(worker), true);
  assert.equal(Object.isFrozen(worker.capabilities), true);
  assert.equal(Object.isFrozen(worker.prohibited), true);
  assert.throws(() => (worker as any).risk = "controlled_write", TypeError);
  assert.throws(() => (worker.capabilities as any).push("infra:mutate"), TypeError);
  assert.throws(() => (worker.prohibited as any).pop(), TypeError);
});
