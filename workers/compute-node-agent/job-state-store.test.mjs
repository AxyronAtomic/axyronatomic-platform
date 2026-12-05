import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, readFile, writeFile } from "node:fs/promises";
import { randomUUID, createHash } from "node:crypto";
import { createLocalJobStateStore, inspectLocalJobState } from "./src/job-state-store.mjs";

function envelope(overrides = {}) {
  const now = new Date();
  return {
    schemaVersion: 1,
    jobId: randomUUID(),
    nonce: randomUUID(),
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60_000).toISOString(),
    kind: "inference",
    modelId: "test-model",
    modelSha256: "a".repeat(64),
    runtime: "llama.cpp",
    resources: { cpuPercent: 25, memoryMb: 1024, gpuPercent: 0, durationSeconds: 30 },
    ...overrides,
  };
}

async function withStore(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "axyron-compute-state-"));
  try { await run(directory); } finally { await rm(directory, { recursive: true, force: true }); }
}

test("persists validated jobs and nonce replay protection across reopen", async () => withStore(async (directory) => {
  const input = envelope();
  const first = createLocalJobStateStore({ directory });
  await first.open();
  const record = await first.recordValidated(input);
  assert.equal(record.type, "validated");
  assert.equal(first.get(input.jobId).state, "validated");
  await first.close();

  const second = createLocalJobStateStore({ directory });
  await second.open();
  assert.equal(second.get(input.jobId).state, "validated");
  await assert.rejects(() => second.recordValidated(input), /duplicate_job_id/);
  await second.close();
}));

test("rejects a replayed nonce even when the job id changes", async () => withStore(async (directory) => {
  const first = envelope();
  const second = envelope({ nonce: first.nonce });
  const store = createLocalJobStateStore({ directory });
  await store.open();
  await store.recordValidated(first);
  await assert.rejects(() => store.recordValidated(second), /nonce_replay/);
  await store.close();
}));

test("serializes writers and does not remove another process lock", async () => withStore(async (directory) => {
  const first = createLocalJobStateStore({ directory });
  await first.open();
  const second = createLocalJobStateStore({ directory });
  await assert.rejects(() => second.open());
  await second.close();
  const lockStillExists = await readFile(path.join(directory, "job-events.lock"), "utf8");
  assert.match(lockStillExists, /pid/);
  await first.close();
}));

test("rejects a modified hash-chained journal", async () => withStore(async (directory) => {
  const input = envelope();
  const store = createLocalJobStateStore({ directory });
  await store.open();
  await store.recordValidated(input);
  await store.close();
  const logPath = path.join(directory, "job-events.jsonl");
  const contents = await readFile(logPath, "utf8");
  await writeFile(logPath, contents.replace("test-model", "evil-model"));
  const reopened = createLocalJobStateStore({ directory });
  await assert.rejects(() => reopened.open(), /event_hash_invalid/);
}));

test("cancellation is persisted and execution remains disabled", async () => withStore(async (directory) => {
  const input = envelope();
  const store = createLocalJobStateStore({ directory });
  await store.open();
  await store.recordValidated(input);
  await store.cancel(input.jobId);
  assert.equal(store.get(input.jobId).state, "cancelled");
  assert.equal(store.capabilities.executesJobs, false);
  assert.equal(store.capabilities.marksRunning, false);
  await store.close();
}));

test("serializes concurrent submissions and accepts a nonce only once", async () => withStore(async (directory) => {
  const first = envelope();
  const second = envelope({ nonce: first.nonce });
  const store = createLocalJobStateStore({ directory });
  await store.open();
  const outcomes = await Promise.allSettled([
    store.recordValidated(first),
    store.recordValidated(second),
  ]);
  assert.equal(outcomes.filter((item) => item.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter((item) => item.status === "rejected").length, 1);
  await store.close();

  const reopened = createLocalJobStateStore({ directory });
  const result = await reopened.open();
  assert.equal(result.eventCount, 1);
  assert.equal(result.jobCount, 1);
  await reopened.close();
}));

test("rejects duplicate event identifiers during open and read-only inspection", async () => withStore(async (directory) => {
  const store = createLocalJobStateStore({ directory });
  await store.open();
  await store.recordValidated(envelope());
  await store.recordValidated(envelope());
  await store.close();

  const logPath = path.join(directory, "job-events.jsonl");
  const records = (await readFile(logPath, "utf8")).trimEnd().split(String.fromCharCode(10)).map((line) => JSON.parse(line));
  records[1].eventId = records[0].eventId;
  const { hash, ...unsigned } = records[1];
  records[1].hash = createHash("sha256").update(JSON.stringify(unsigned)).digest("hex");
  await writeFile(logPath, records.map((record) => JSON.stringify(record)).join(String.fromCharCode(10)) + String.fromCharCode(10));

  const reopened = createLocalJobStateStore({ directory });
  await assert.rejects(() => reopened.open(), /event_id_replay/);
  await assert.rejects(() => inspectLocalJobState({ directory }), /event_id_replay/);
}));

test("read-only inspection distinguishes a missing directory without creating it", async () => withStore(async (directory) => {
  const missing = path.join(directory, "not-created");
  const result = await inspectLocalJobState({ directory: missing });
  assert.deepEqual(result, { present: false, status: "journal_directory_missing", readOnly: true });
  await assert.rejects(() => readFile(missing), /ENOENT/);
}));

test("read-only inspection verifies a valid journal without acquiring a lock", async () => withStore(async (directory) => {
  const input = envelope();
  const store = createLocalJobStateStore({ directory });
  await store.open();
  await store.recordValidated(input);
  await store.close();

  const result = await inspectLocalJobState({ directory });
  assert.equal(result.status, "verified");
  assert.equal(result.readOnly, true);
  assert.equal(result.eventCount, 1);
  assert.equal(result.jobCount, 1);
  await assert.rejects(() => readFile(path.join(directory, "job-events.lock")), /ENOENT/);
}));
