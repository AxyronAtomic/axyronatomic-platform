import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  createDb,
  createSqliteAeeOrchestrationStore,
  createSqliteAeeWorkerQueue,
  migrateSchema,
  users,
} from "@axyron/db";
import { AeeOrchestrator } from "./orchestrator.ts";
import { createWorkerTaskHandlers } from "./worker-handlers.ts";
import { AeeWorkerOrganization } from "../workers/organization.ts";
import { createAeeEngineInvoker } from "../workers/engine-adapter.ts";
import type { AeeObjectiveRecord, AeePlanTaskRecord } from "@axyron/aee-contracts";

function runWorker(file: string, objectiveId: string) {
  const helper = path.resolve(import.meta.dirname, "process-runner.test-helper.ts");
  const root = path.resolve(import.meta.dirname, "../../../..");
  return new Promise<{ code: number | null; output: any; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, ["--import", "tsx", helper, file, objectiveId], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { stderr += String(chunk); });
    child.on("close", (code) => {
      let output: any = null;
      try { output = JSON.parse(stdout.trim().split("\n").at(-1) ?? "null"); } catch {}
      resolve({ code, output, stderr });
    });
  });
}

test("two independent processes coordinate one objective with fenced, non-duplicated work", { timeout: 60_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aee-multiprocess-"));
  const file = path.join(dir, "aee.sqlite");
  const created = createDb(file);
  created.sqlite.pragma("busy_timeout = 10000");
  created.sqlite.pragma("journal_mode = WAL");
  migrateSchema(created.sqlite);
  created.db.insert(users).values({
    id: "admin-int",
    email: `admin-multiprocess-${Date.now()}@test.local`,
    passwordHash: "not-used",
    role: "admin",
    status: "active",
    emailVerifiedAt: new Date(),
    termsAcceptedAt: new Date(),
    createdAt: new Date(),
    updatedAt: new Date(),
  }).run();
  const queue = createSqliteAeeWorkerQueue(created.sqlite);
  const store = createSqliteAeeOrchestrationStore(created.sqlite);
  const organization = new AeeWorkerOrganization({
    invoker: createAeeEngineInvoker({ db: created.db, actorId: "admin-int" }),
  });
  const orchestrator = new AeeOrchestrator({
    store,
    queue,
    handlers: createWorkerTaskHandlers(organization),
  });
  try {
    await orchestrator.installWorkerCatalog();
    const now = new Date();
    for (const worker of queue.listWorkers(100) as any[]) {
      queue.transitionWorkerStatus(worker.id, "registered", "enabled", now);
    }
    const planned = await orchestrator.submitObjective({
      actorId: "admin-int",
      title: "Analyze platform status",
      description: "Analyze objective and produce a verified plan.",
      kind: "generic",
      priority: 70,
      maxCycles: 20,
      metadata: { constraints: ["local_deterministic", "no_real_side_effects"] },
      idempotencyKey: "multiprocess-objective-1",
    });
    const [left, right] = await Promise.all([
      runWorker(file, planned.objective.id),
      runWorker(file, planned.objective.id),
    ]);
    assert.equal(left.code, 0, left.stderr);
    assert.equal(right.code, 0, right.stderr);
    // Both processes race on the same objective: a worker that loses the
    // objective CAS can exit with a stale "running" snapshot before its peer
    // finishes. The durable objective row is the source of truth, not either
    // worker's stdout snapshot, so wait (bounded) for it to complete.
    const deadline = Date.now() + 10_000;
    let objective = await store.getObjective(planned.objective.id) as AeeObjectiveRecord | null;
    while (objective?.status !== "completed" && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 75));
      objective = await store.getObjective(planned.objective.id) as AeeObjectiveRecord | null;
    }
    if (objective?.status !== "completed") {
      assert.fail(
        `objective never reached completed; last status=${objective?.status ?? "missing"};`
          + ` left=${JSON.stringify(left.output)} stderr=${JSON.stringify(left.stderr)};`
          + ` right=${JSON.stringify(right.output)} stderr=${JSON.stringify(right.stderr)}`,
      );
    }
    assert.equal(objective.status, "completed");
    const tasks = await store.listTasks(planned.objective.id, 500) as AeePlanTaskRecord[];
    assert.equal(tasks.length, 4);
    assert.ok(tasks.every((task) => task.status === "completed"));
    const queueTasks = queue.listTasks() as any[];
    assert.equal(queueTasks.length, 4);
    assert.ok(queueTasks.every((task) => task.status === "completed" && task.attempts === 1));
    assert.equal(new Set(queueTasks.map((task) => task.result?.resultHash)).size, 4);
    const events = await store.listEvents(planned.objective.id, 500);
    assert.equal(events.filter((event) => event.kind === "task.assigned").length, 4);

    // appendJournal must be atomic: if the decision insert conflicts, the event
    // inserted earlier in the same transaction must also be rolled back.
    await store.appendDecision({
      id: "journal-conflict-decision",
      objectiveId: planned.objective.id,
      taskId: null,
      kind: "test.seed",
      actor: "admin-int",
      reason: "seed duplicate decision id",
      payload: {},
      createdAt: new Date(),
    });
    await assert.rejects(
      async () => store.appendJournal(
        {
          id: "journal-rollback-event",
          objectiveId: planned.objective.id,
          taskId: null,
          kind: "test.rollback",
          severity: "info",
          actor: "admin-int",
          payload: {},
          createdAt: new Date(),
        },
        {
          id: "journal-conflict-decision",
          objectiveId: planned.objective.id,
          taskId: null,
          kind: "test.conflict",
          actor: "admin-int",
          reason: "force rollback",
          payload: {},
          createdAt: new Date(),
        },
      ),
    );
    const afterRollback = await store.listEvents(planned.objective.id, 500);
    assert.equal(afterRollback.some((event) => event.id === "journal-rollback-event"), false);
  } finally {
    created.sqlite.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
