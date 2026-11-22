import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { createDb, migrateSchema, users } from "@axyron/db";
import {
  AEE_WORKER_SCHEMA_VERSION,
  type AeeWorkerResultEnvelope,
  type AeeWorkerTaskEnvelope,
} from "@axyron/aee-contracts";
import { AEE_WORKERS } from "./registry.ts";
import { AEE_WORKER_CONTRACTS } from "./contracts.ts";
import { createAeeEngineInvoker } from "./engine-adapter.ts";
import { AeeWorkerOrganization } from "./organization.ts";
import { AeeWorkerCollaboration } from "./collaboration.ts";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-workers-organization-"));
  const { db, sqlite } = createDb(path.join(dir, "organization.sqlite"));
  migrateSchema(sqlite);
  const adminId = randomUUID();
  const now = new Date("2030-01-01T00:00:00.000Z");
  db.insert(users).values({
    id: adminId,
    email: `workers-${adminId}@test.local`,
    passwordHash: "x",
    role: "admin",
    termsAcceptedAt: now,
    createdAt: now,
    updatedAt: now,
  }).run();
  const invoker = createAeeEngineInvoker({ db, actorId: adminId });
  const organization = new AeeWorkerOrganization({ invoker });
  return {
    dir, sqlite, organization,
    close() {
      sqlite.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

const WORKER_INPUTS: Record<string, Record<string, unknown>> = {
  "worker-01": { objective: "plan platform change", constraints: ["local only"] },
  "worker-02": {
    objective: "orchestrate plan",
    planId: "plan-1",
    steps: [{
      stepId: "s1", description: "inspect core", dependsOn: [],
      requiredCapabilities: ["aee:read"], engine: "atomic_core", risk: "read_only",
    }],
  },
  "worker-03": {
    objective: "supervise",
    assignments: [{ taskId: "t1", status: "leased" }],
    failedTaskIds: [],
  },
  "worker-04": {
    objective: "manage memory", namespace: "notes", key: "k1", action: "put",
    content: { note: "governed local note" },
  },
  "worker-05": { objective: "curate knowledge", sourceIds: ["local:source-1"], classification: "internal" },
  "worker-06": { objective: "audit memory", checkDuplicates: true, checkConflicts: true },
  "worker-07": { objective: "research topic", topic: "governed research", sources: ["local:doc-1"] },
  "worker-08": { objective: "technical analysis", subject: "architecture", references: ["ref-1"] },
  "worker-09": { objective: "scientific analysis", subject: "reproducibility", references: ["paper-1"] },
  "worker-10": { objective: "learning analysis", learningId: "learning-1", metrics: { accuracy: 0.9 } },
  "worker-11": {
    objective: "curate dataset", datasetRef: "dataset:local", expectedRecords: 10,
    checks: ["schema", "provenance"],
  },
  "worker-12": { objective: "learning plan", constraints: ["no real training"] },
  "worker-13": { objective: "integrate knowledge", items: [{ id: "item-1" }], targetNamespace: "kb" },
  "worker-14": {
    objective: "training plan", modelRef: "model:a", datasetRef: "dataset:a",
    budget: { gpuHours: 0 },
  },
  "worker-15": {
    objective: "training operation", modelRef: "model:a", config: { epochs: 1 },
    authorized: false,
  },
  "worker-16": {
    objective: "monitor training", metrics: { loss: 2 }, thresholds: { loss: 1 },
  },
  "worker-17": {
    objective: "design experiment", hypothesis: "bounded change improves quality",
    variables: { x: 1 }, successCriteria: ["quality metric improves"],
  },
  "worker-18": { objective: "preflight experiment", experimentId: "exp-1", resources: { gpu: 0 } },
  "worker-19": { objective: "analyze experiment", experimentId: "exp-1", observations: { loss: 1 } },
  "worker-20": { objective: "design benchmark", subject: "model:a", suite: "local", metrics: ["accuracy"] },
  "worker-21": {
    objective: "evaluate quality", subjectType: "worker", subjectId: "task-1",
    suite: "local", metrics: { accuracy: 0.9 }, score: 90,
  },
  "worker-22": {
    objective: "detect regression", subjectId: "model:a",
    baseline: { accuracy: 0.9 }, current: { accuracy: 0.8 },
  },
  "worker-23": {
    objective: "optimize architecture", subject: "architecture",
    rationale: "reduce coupling", parameters: { improvements: ["split module"] },
  },
  "worker-24": {
    objective: "optimize code", subject: "code",
    rationale: "reduce complexity", parameters: {},
  },
  "worker-25": {
    objective: "plan evolution", lineage: "main", version: "v2", manifest: { changes: [] },
  },
  "worker-26": {
    objective: "audit security", target: "api", scope: ["api"], controls: ["auth"],
  },
  "worker-27": {
    objective: "analyze vulnerability", findingId: "finding-1",
    description: "bounded finding", cvss: 5,
  },
  "worker-28": {
    objective: "propose defense", vulnerabilityId: "vuln-1",
    mitigations: ["restrict scope"], constraints: ["no production mutation"],
  },
  "worker-29": {
    objective: "diagnose recovery", sourceType: "gpu_bridge_job",
    sourceId: "job-1", symptoms: ["worker offline"],
  },
  "worker-30": {
    objective: "independent audit", subjectType: "worker", subjectId: "task-1",
    producerWorkerId: "worker-21", evidenceRefs: ["evaluation:1"], criteria: ["evidence traceability"],
  },
};

function taskFor(workerId: string, overrides: Partial<AeeWorkerTaskEnvelope> = {}): AeeWorkerTaskEnvelope {
  const definition = AEE_WORKERS.find((entry) => entry.id === workerId);
  const contract = AEE_WORKER_CONTRACTS[workerId];
  if (!definition || !contract) throw new Error(`unknown test worker: ${workerId}`);
  return {
    schemaVersion: AEE_WORKER_SCHEMA_VERSION,
    taskId: `task-${workerId}`,
    taskType: contract.taskTypes[0],
    objectiveId: `objective-${workerId}`,
    correlationId: `correlation-${workerId}`,
    idempotencyKey: `idempotency-${workerId}`,
    producerWorkerId: "worker-01",
    targetWorkerId: workerId,
    team: definition.team,
    requiredCapabilities: ["aee:read"],
    risk: contract.risk,
    input: WORKER_INPUTS[workerId],
    createdAt: new Date("2030-01-01T00:00:00.000Z"),
    deadlineAt: new Date("2030-01-01T01:00:00.000Z"),
    attempts: 0,
    evidenceRequired: true,
    requestedEngine: null,
    ...overrides,
  };
}

function fakeResult(task: AeeWorkerTaskEnvelope, producerWorkerId: string): AeeWorkerResultEnvelope {
  return {
    schemaVersion: AEE_WORKER_SCHEMA_VERSION,
    resultId: randomUUID(),
    taskId: task.taskId,
    correlationId: task.correlationId,
    objectiveId: task.objectiveId,
    producerWorkerId,
    status: "succeeded",
    output: { summary: "fake", status: "completed", findings: [], artifacts: {}, result: {}, confidence: 1, warnings: [] },
    evidence: [{ kind: "test", reference: `task:${task.taskId}`, digest: null }],
    engineCalls: [],
    confidence: 1,
    warnings: [],
    producedAt: new Date("2030-01-01T00:00:01.000Z"),
  };
}

test("discovers 30 integrated workers and covers all ten engines", () => {
  const context = setup();
  try {
    const coverage = context.organization.coverage();
    assert.equal(coverage.workersTotal, 30);
    assert.equal(coverage.workersImplemented, 30);
    assert.equal(coverage.workersIntegrated, 30);
    assert.equal(coverage.workersValidated, 30);
    assert.equal(coverage.enginesTotal, 10);
    assert.equal(coverage.enginesIntegrated, 10);
    assert.deepEqual(coverage.missingContracts, []);
    assert.deepEqual(coverage.missingHandlers, []);
    assert.deepEqual(coverage.invalidEngines, []);
    assert.equal(context.organization.discover({ team: "cybersecurity" }).length, 3);
    assert.ok(context.organization.discover({
      capabilities: ["aee:memory:read"], engine: "memory",
    }).some((worker) => worker.workerId === "worker-04"));
    assert.ok(context.organization.capabilityInventory()["aee:evaluate"].length >= 7);
  } finally {
    context.close();
  }
});

test("executes all 30 workers through their real handlers and engines", async () => {
  const context = setup();
  try {
    const tasks = AEE_WORKERS.map((worker) => taskFor(worker.id));
    const submitted = tasks.map((task) => context.organization.submit(task));
    assert.equal(submitted.length, 30);
    const results = await Promise.all(tasks.map((task) => context.organization.awaitTask(task.taskId)));
    assert.equal(results.length, 30);
    for (const result of results) {
      assert.ok(result.evidence.length >= 1);
      assert.ok(result.engineCalls.length >= 1);
      assert.ok(result.confidence >= 0 && result.confidence <= 1);
      assert.notEqual(result.status, "failed");
    }
    const byId = new Map(results.map((result) => [result.producerWorkerId, result]));
    assert.equal(byId.get("worker-04")?.status, "succeeded");
    assert.equal(byId.get("worker-15")?.status, "blocked");
    assert.equal(byId.get("worker-18")?.status, "blocked");
    assert.equal(byId.get("worker-30")?.status, "needs_review");
    const stats = context.organization.stats();
    assert.equal(stats.byStatus.failed, 0);
    assert.equal(stats.byStatus.dead_letter, 0);
    assert.equal(
      stats.byStatus.completed + stats.byStatus.needs_review + stats.byStatus.blocked,
      30,
    );
  } finally {
    context.close();
  }
});

test("delegates, detects conflicts, enforces independent review and resolves safely", async () => {
  const context = setup();
  try {
    const delegated = await context.organization.delegate({
      fromWorkerId: "worker-02",
      toWorkerId: "worker-20",
      task: taskFor("worker-20", {
        taskId: "delegated-benchmark",
        objectiveId: "objective-delegated",
        correlationId: "correlation-delegated",
        idempotencyKey: "idempotency-delegated",
      }),
    });
    assert.equal(delegated.status === "queued" || delegated.status === "running", true);
    await context.organization.awaitTask("delegated-benchmark");
    assert.ok(context.organization.mailbox("worker-20").some((message) => message.kind === "delegation"));

    const first = taskFor("worker-20", {
      taskId: "conflict-a",
      objectiveId: "objective-conflict",
      idempotencyKey: "idempotency-conflict-a",
      input: { objective: "compare", subject: "a", suite: "suite-a", metrics: ["accuracy"] },
    });
    const second = taskFor("worker-20", {
      taskId: "conflict-b",
      objectiveId: "objective-conflict",
      idempotencyKey: "idempotency-conflict-b",
      input: { objective: "compare", subject: "b", suite: "suite-b", metrics: ["latency"] },
    });
    context.organization.submit(first);
    context.organization.submit(second);
    await Promise.all([
      context.organization.awaitTask(first.taskId),
      context.organization.awaitTask(second.taskId),
    ]);
    const conflicts = context.organization.listConflicts("open");
    assert.equal(conflicts.length, 1);
    assert.equal(conflicts[0].taskIds.length, 2);
    assert.throws(
      () => context.organization.review(first.taskId, "worker-20"),
      /worker_self_review_forbidden/,
    );
    const review = context.organization.review(first.taskId, "worker-30");
    assert.equal(review.independent, true);
    assert.ok(review.score >= 70);
    const resolved = context.organization.resolveConflict(
      conflicts[0].id, "worker-30", first.taskId,
    );
    assert.equal(resolved.status, "resolved");
    assert.equal(context.organization.listConflicts("open").length, 0);
  } finally {
    context.close();
  }
});

test("retries a transient worker failure within the bounded attempt budget", async () => {
  const context = setup();
  try {
    let attempts = 0;
    const collaboration = new AeeWorkerCollaboration({
      registry: context.organization.registry,
      defaultLeaseMs: 60_000,
      maxAttempts: 2,
      clock: () => new Date("2030-01-01T00:00:00.000Z"),
      executor: {
        async execute({ envelope, workerId }) {
          attempts += 1;
          if (attempts === 1) throw new Error("transient_fixture_failure");
          return fakeResult(envelope, workerId);
        },
      },
    });
    const task = taskFor("worker-20", {
      taskId: "retry-task",
      idempotencyKey: "idempotency-retry",
    });
    collaboration.submit(task);
    const result = await collaboration.awaitTask(task.taskId);
    assert.equal(result.producerWorkerId, "worker-20");
    const completed = collaboration.getTask(task.taskId);
    assert.equal(completed?.status, "completed");
    assert.equal(completed?.attempts, 2);
    assert.equal(attempts, 2);
  } finally {
    context.close();
  }
});


test("does not allow an execution attempt token below one", async () => {
  const context = setup();
  try {
    const task = taskFor("worker-20", {
      taskId: "invalid-attempt-token",
      idempotencyKey: "idempotency-invalid-attempt-token",
    });
    await assert.rejects(
      () => context.organization.executeContractTask({
        workerId: "worker-20",
        taskId: task.taskId,
        objectiveId: task.objectiveId,
        correlationId: task.correlationId,
        idempotencyKey: task.idempotencyKey,
        input: task.input,
        requiredCapabilities: task.requiredCapabilities,
        risk: task.risk,
        deadlineAt: task.deadlineAt,
        attempts: task.attempts,
        attemptToken: 0,
      }),
      /invalid_attempt_token/,
    );
  } finally {
    context.close();
  }
});


test("renews only the current live worker lease and fences stale attempts", async () => {
  const context = setup();
  try {
    const collaboration = new AeeWorkerCollaboration({
      registry: context.organization.registry,
      defaultLeaseMs: 10_000,
      clock: () => new Date("2030-01-01T00:00:00.000Z"),
      executor: {
        execute: async ({ envelope, workerId }) => fakeResult(envelope, workerId),
      },
    });
    const task = taskFor("worker-20", {
      taskId: "lease-renewal-task",
      idempotencyKey: "idempotency-lease-renewal",
    });
    const submitted = collaboration.submit(task);
    const renewed = collaboration.renewLease(submitted.taskId, 1, 20_000);
    assert.equal(renewed.attemptToken, 1);
    assert.equal(renewed.status, "running");
    assert.throws(
      () => collaboration.renewLease(submitted.taskId, 0),
      /invalid_attempt_token/,
    );
    assert.throws(
      () => collaboration.renewLease(submitted.taskId, 2),
      /stale_worker_lease/,
    );
    await collaboration.awaitTask(task.taskId);
  } finally {
    context.close();
  }
});
