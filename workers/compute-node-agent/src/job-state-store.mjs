import os from "node:os";
import path from "node:path";
import { constants } from "node:fs";
import { mkdir, open, lstat, unlink, realpath } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { validateLocalJobEnvelope } from "./supervisor-contract.mjs";

const DEFAULT_DIRECTORY = process.env.AXYRON_COMPUTE_STATE_DIR?.trim()
  || (process.platform === "win32"
    ? path.join(process.env.LOCALAPPDATA || os.homedir(), "Axyron", "Compute", "state")
    : path.join(os.homedir(), ".local", "state", "axyron-compute"));
const LOG_NAME = "job-events.jsonl";
const LOCK_NAME = "job-events.lock";
const MAX_LOG_BYTES = 32 * 1024 * 1024;
const MAX_EVENTS = 100_000;
const ZERO_HASH = "0".repeat(64);
const DIRECTORY_FLAGS = constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const TRANSITIONS = Object.freeze({ validated: ["cancelled"], cancelled: [], completed: [], failed: [] });

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function hashEvent(event) {
  return createHash("sha256").update(JSON.stringify(event)).digest("hex");
}

function validUuid(value) {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

async function verifyStateDirectory(directoryPath, { create = false } = {}) {
  if (create) await mkdir(directoryPath, { recursive: true, mode: 0o700 });
  const resolved = await realpath(directoryPath);
  if (resolved !== path.resolve(directoryPath)) fail("compute_state_directory_path_not_canonical");
  const info = await lstat(directoryPath);
  if (!info.isDirectory() || info.isSymbolicLink()) fail("compute_state_directory_invalid");
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) fail("compute_state_directory_wrong_owner");
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) fail("compute_state_directory_permissions_too_open");
  return info;
}

async function syncStateDirectory(directoryPath) {
  if (process.platform === "win32") return;
  const directory = await open(directoryPath, DIRECTORY_FLAGS);
  try { await directory.sync(); } finally { await directory.close(); }
}

function assertSafeRegularFile(info, label) {
  if (!info.isFile()) fail(label + "_not_regular_file");
  if (typeof process.getuid === "function" && info.uid !== process.getuid()) fail(label + "_wrong_owner");
  if (process.platform !== "win32" && (info.mode & 0o077) !== 0) fail(label + "_permissions_too_open");
}

function validateEventRecord(record, expectedSequence, previousHash) {
  if (!record || typeof record !== "object" || Array.isArray(record)) fail("compute_state_record_invalid");
  const keys = ["sequence", "eventId", "type", "jobId", "nonce", "at", "previousHash", "data", "hash"];
  if (Object.keys(record).length !== keys.length || keys.some((key) => !Object.hasOwn(record, key))) {
    fail("compute_state_record_fields_invalid");
  }
  if (record.sequence !== expectedSequence || !validUuid(record.eventId) || !validUuid(record.jobId)) {
    fail("compute_state_sequence_or_id_invalid");
  }
  if (record.nonce !== null && !validUuid(record.nonce)) fail("compute_state_nonce_invalid");
  if (typeof record.at !== "string" || !Number.isFinite(Date.parse(record.at))
    || new Date(record.at).toISOString() !== record.at) fail("compute_state_timestamp_invalid");
  if (record.previousHash !== previousHash || typeof record.hash !== "string") fail("compute_state_chain_invalid");
  const { hash, ...unsigned } = record;
  if (hashEvent(unsigned) !== hash) fail("compute_state_event_hash_invalid");
  return record;
}

export function createLocalJobStateStore({ directory = DEFAULT_DIRECTORY, maxEvents = MAX_EVENTS } = {}) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) fail("compute_state_directory_must_be_absolute");
  if (!Number.isInteger(maxEvents) || maxEvents < 1 || maxEvents > MAX_EVENTS) fail("compute_state_max_events_invalid");

  const directoryPath = path.resolve(directory);
  const logPath = path.join(directoryPath, LOG_NAME);
  const lockPath = path.join(directoryPath, LOCK_NAME);
  const jobs = new Map();
  const nonces = new Set();
  const eventIds = new Set();
  let lockHandle = null;
  let lockCreated = false;
  let logHandle = null;
  let previousHash = ZERO_HASH;
  let sequence = 0;
  let closed = false;
  let poisoned = false;
  let appendTail = Promise.resolve();

  function assertOpen() {
    if (closed || !lockHandle || !logHandle) fail("compute_state_store_not_open");
    if (poisoned) fail("compute_state_store_poisoned_after_append_error");
  }

  function applyRecord(record) {
    if (eventIds.has(record.eventId)) fail("compute_state_event_id_replay");
    if (record.type === "validated") {
      if (jobs.has(record.jobId)) fail("compute_state_duplicate_job_id");
      if (!validUuid(record.nonce) || nonces.has(record.nonce)) fail("compute_state_nonce_replay");
      const data = record.data;
      if (!data || typeof data.modelId !== "string" || typeof data.modelSha256 !== "string"
        || typeof data.runtime !== "string" || !data.resources || data.status !== "validated_not_executable") {
        fail("compute_state_validated_payload_invalid");
      }
      jobs.set(record.jobId, {
        state: "validated",
        nonce: record.nonce,
        modelId: data.modelId,
        modelSha256: data.modelSha256,
      });
      nonces.add(record.nonce);
      eventIds.add(record.eventId);
      return;
    }
    if (record.type !== "transition") fail("compute_state_event_type_invalid");
    const current = jobs.get(record.jobId);
    if (!current || record.nonce !== current.nonce) fail("compute_state_transition_job_missing_or_nonce_mismatch");
    const nextState = record.data?.state;
    if (!TRANSITIONS[current.state]?.includes(nextState)) fail("compute_state_transition_invalid");
    jobs.set(record.jobId, { ...current, state: nextState });
    eventIds.add(record.eventId);
  }

  async function appendSerialized(type, jobId, nonce, data, at) {
    assertOpen();
    if (sequence >= maxEvents) fail("compute_state_event_limit_reached");
    if (!(at instanceof Date) || !Number.isFinite(at.getTime())) fail("compute_state_timestamp_invalid");
    const unsigned = {
      sequence: sequence + 1,
      eventId: randomUUID(),
      type,
      jobId,
      nonce,
      at: at.toISOString(),
      previousHash,
      data,
    };
    const record = { ...unsigned, hash: hashEvent(unsigned) };
    // Validate the state transition before writing bytes. The serialized queue
    // makes duplicate/replay checks atomic within this process.
    if (type === "validated") {
      if (jobs.has(jobId)) fail("compute_state_duplicate_job_id");
      if (!validUuid(nonce) || nonces.has(nonce)) fail("compute_state_nonce_replay");
      if (!data || typeof data.modelId !== "string" || typeof data.modelSha256 !== "string"
        || typeof data.runtime !== "string" || !data.resources || data.status !== "validated_not_executable") {
        fail("compute_state_validated_payload_invalid");
      }
    } else if (type === "transition") {
      const current = jobs.get(jobId);
      if (!current || current.nonce !== nonce) fail("compute_state_transition_job_missing_or_nonce_mismatch");
      if (!TRANSITIONS[current.state]?.includes(data?.state)) fail("compute_state_transition_invalid");
    } else {
      fail("compute_state_event_type_invalid");
    }
    const line = Buffer.from(JSON.stringify(record) + "\n", "utf8");
    const info = await logHandle.stat();
    if (info.size + line.length > MAX_LOG_BYTES) fail("compute_state_log_size_limit_reached");
    let offset = 0;
    let appendStarted = false;
    try {
      while (offset < line.length) {
        appendStarted = true;
        const result = await logHandle.write(line, offset, line.length - offset, null);
        if (result.bytesWritten <= 0) fail("compute_state_append_failed");
        offset += result.bytesWritten;
      }
      await logHandle.sync();
      // The record is durable before memory state advances. If state application
      // unexpectedly fails, poison this instance rather than appending behind a
      // durable event that this process cannot safely account for.
      applyRecord(record);
      sequence = record.sequence;
      previousHash = record.hash;
      return Object.freeze(record);
    } catch (error) {
      if (appendStarted) poisoned = true;
      throw error;
    }
  }

  async function append(type, jobId, nonce, data, at) {
    const operation = appendTail.then(() => appendSerialized(type, jobId, nonce, data, at));
    appendTail = operation.catch(() => {});
    return operation;
  }

  async function openStore() {
    if (lockHandle || closed) fail("compute_state_store_already_open_or_closed");
    await verifyStateDirectory(directoryPath, { create: true });

    try {
      lockHandle = await open(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600);
      lockCreated = true;
      const lockInfo = await lockHandle.stat();
      assertSafeRegularFile(lockInfo, "compute_state_lock");
      if (lockInfo.nlink !== 1) fail("compute_state_lock_hardlink_rejected");
      await lockHandle.writeFile(JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }) + "\n");
      await lockHandle.sync();

      const logFlags = constants.O_CREAT | constants.O_APPEND | constants.O_RDWR | (constants.O_NOFOLLOW ?? 0);
      let priorLogInfo = null;
      try {
        priorLogInfo = await lstat(logPath);
        assertSafeRegularFile(priorLogInfo, "compute_state_log");
        if (priorLogInfo.nlink !== 1) fail("compute_state_log_hardlink_rejected");
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
      logHandle = await open(logPath, logFlags, 0o600);
      const logInfo = await logHandle.stat();
      assertSafeRegularFile(logInfo, "compute_state_log");
      if (logInfo.nlink !== 1) fail("compute_state_log_hardlink_rejected");
      if (priorLogInfo && (priorLogInfo.dev !== logInfo.dev || priorLogInfo.ino !== logInfo.ino)) {
        fail("compute_state_log_changed_during_open");
      }
      await syncStateDirectory(directoryPath);
      if (logInfo.size > MAX_LOG_BYTES) fail("compute_state_log_size_limit_reached");

      if (logInfo.size > 0) {
        const raw = await logHandle.readFile("utf8");
        if (!raw.endsWith("\n")) fail("compute_state_log_truncated");
        const lines = raw.split("\n");
        lines.pop();
        if (lines.length > maxEvents) fail("compute_state_event_limit_reached");
        for (const line of lines) {
          if (!line) fail("compute_state_empty_record");
          let parsed;
          try { parsed = JSON.parse(line); } catch { fail("compute_state_json_invalid"); }
          const record = validateEventRecord(parsed, sequence + 1, previousHash);
          applyRecord(record);
          sequence = record.sequence;
          previousHash = record.hash;
        }
      }
      return Object.freeze({ opened: true, eventCount: sequence, jobCount: jobs.size, tamperEvident: true });
    } catch (error) {
      await logHandle?.close().catch(() => {});
      logHandle = null;
      await lockHandle?.close().catch(() => {});
      lockHandle = null;
      if (lockCreated) {
        await unlink(lockPath).catch(() => {});
        await syncStateDirectory(directoryPath).catch(() => {});
      }
      lockCreated = false;
      throw error;
    }
  }

  async function recordValidated(envelope, { now = new Date(), maxGpuPercent = 100, maxDurationSeconds = 900 } = {}) {
    assertOpen();
    const result = validateLocalJobEnvelope(envelope, { now, maxGpuPercent, maxDurationSeconds });
    if (!result.accepted) fail("compute_state_envelope_rejected:" + result.reason);
    if (jobs.has(envelope.jobId)) fail("compute_state_duplicate_job_id");
    if (nonces.has(envelope.nonce)) fail("compute_state_nonce_replay");
    if (!(now instanceof Date) || Date.parse(envelope.expiresAt) <= now.getTime()) fail("compute_state_envelope_expired");
    return append("validated", envelope.jobId, envelope.nonce, {
      modelId: envelope.modelId,
      modelSha256: envelope.modelSha256,
      runtime: envelope.runtime,
      resources: envelope.resources,
      status: "validated_not_executable",
    }, now);
  }

  async function cancel(jobId, { now = new Date() } = {}) {
    assertOpen();
    if (!validUuid(jobId)) fail("compute_state_job_id_invalid");
    const current = jobs.get(jobId);
    if (!current || !TRANSITIONS[current.state]?.includes("cancelled")) fail("compute_state_job_not_cancellable");
    return append("transition", jobId, current.nonce, { state: "cancelled" }, now);
  }

  function get(jobId) {
    assertOpen();
    if (!validUuid(jobId)) fail("compute_state_job_id_invalid");
    const current = jobs.get(jobId);
    return current ? Object.freeze({ jobId, ...current }) : null;
  }

  async function close() {
    if (closed) return;
    await appendTail;
    closed = true;
    await logHandle?.sync().catch(() => {});
    await logHandle?.close().catch(() => {});
    logHandle = null;
    await lockHandle?.close().catch(() => {});
    lockHandle = null;
    if (lockCreated) {
      await unlink(lockPath).catch(() => {});
      await syncStateDirectory(directoryPath).catch(() => {});
    }
    lockCreated = false;
  }

  return Object.freeze({
    open: openStore,
    recordValidated,
    cancel,
    get,
    close,
    capabilities: Object.freeze({
      durableLocalJournal: true,
      appendOnly: true,
      hashChained: true,
      crossProcessExclusiveLock: true,
      nonceReplayProtection: true,
      executesJobs: false,
      marksRunning: false,
      tamperProofAgainstLocalAdministrator: false,
      staleLockRecovery: "manual_operator_action_only",
      refusesFurtherWritesAfterAppendFailure: true,
    }),
  });
}

/**
 * Read-only recovery inspection. Unlike open(), this function never creates
 * the state directory, lock file, journal, or replay index.
 */
export async function inspectLocalJobState({ directory = DEFAULT_DIRECTORY } = {}) {
  if (typeof directory !== "string" || !path.isAbsolute(directory)) fail("compute_state_directory_must_be_absolute");
  const directoryPath = path.resolve(directory);
  const logPath = path.join(directoryPath, LOG_NAME);
  let directoryInfo;
  try {
    directoryInfo = await lstat(directoryPath);
  } catch (error) {
    if (error?.code === "ENOENT") return Object.freeze({ present: false, status: "journal_directory_missing", readOnly: true });
    throw error;
  }
  if (!directoryInfo.isDirectory() || directoryInfo.isSymbolicLink()) fail("compute_state_directory_invalid");
  if (typeof process.getuid === "function" && directoryInfo.uid !== process.getuid()) fail("compute_state_directory_wrong_owner");
  if (process.platform !== "win32" && (directoryInfo.mode & 0o077) !== 0) fail("compute_state_directory_permissions_too_open");
  if (await realpath(directoryPath) !== directoryPath) fail("compute_state_directory_path_not_canonical");

  let before;
  try {
    before = await lstat(logPath);
  } catch (error) {
    if (error?.code === "ENOENT") return Object.freeze({ present: false, status: "journal_missing", readOnly: true });
    throw error;
  }
  assertSafeRegularFile(before, "compute_state_log");
  if (before.nlink !== 1) fail("compute_state_log_hardlink_rejected");
  if (before.size > MAX_LOG_BYTES) fail("compute_state_log_size_limit_reached");

  let handle;
  try {
    handle = await open(logPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino
      || opened.uid !== before.uid || opened.nlink !== 1 || opened.size !== before.size) {
      fail("compute_state_log_changed_during_open");
    }
    const raw = await handle.readFile({ encoding: "utf8" });
    const after = await handle.stat();
    if (after.dev !== opened.dev || after.ino !== opened.ino || after.size !== opened.size
      || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
      || Buffer.byteLength(raw, "utf8") !== opened.size) {
      fail("compute_state_log_changed_during_read");
    }
    if (raw.length > 0 && !raw.endsWith("\n")) fail("compute_state_log_truncated");
    const lines = raw.length ? raw.slice(0, -1).split("\n") : [];
    if (lines.length > MAX_EVENTS) fail("compute_state_event_limit_reached");
    const jobs = new Map();
    const nonces = new Set();
    const eventIds = new Set();
    let previousHash = ZERO_HASH;
    let sequence = 0;
    for (const line of lines) {
      if (!line) fail("compute_state_empty_record");
      let parsed;
      try { parsed = JSON.parse(line); } catch { fail("compute_state_json_invalid"); }
      const record = validateEventRecord(parsed, sequence + 1, previousHash);
      if (eventIds.has(record.eventId)) fail("compute_state_event_id_replay");
      if (record.type === "validated") {
        if (jobs.has(record.jobId)) fail("compute_state_duplicate_job_id");
        if (!validUuid(record.nonce) || nonces.has(record.nonce)) fail("compute_state_nonce_replay");
        const data = record.data;
        if (!data || typeof data.modelId !== "string" || typeof data.modelSha256 !== "string"
          || typeof data.runtime !== "string" || !data.resources || data.status !== "validated_not_executable") {
          fail("compute_state_validated_payload_invalid");
        }
        jobs.set(record.jobId, { state: "validated", nonce: record.nonce });
        nonces.add(record.nonce);
      } else if (record.type === "transition") {
        const current = jobs.get(record.jobId);
        const nextState = record.data?.state;
        if (!current || record.nonce !== current.nonce) fail("compute_state_transition_job_missing_or_nonce_mismatch");
        if (!TRANSITIONS[current.state]?.includes(nextState)) fail("compute_state_transition_invalid");
        jobs.set(record.jobId, { ...current, state: nextState });
      } else {
        fail("compute_state_event_type_invalid");
      }
      eventIds.add(record.eventId);
      sequence = record.sequence;
      previousHash = record.hash;
    }
    return Object.freeze({
      present: true,
      status: "verified",
      readOnly: true,
      eventCount: sequence,
      jobCount: jobs.size,
      pendingValidatedJobs: [...jobs.values()].filter((job) => job.state === "validated").length,
      tamperEvident: true,
      tamperProofAgainstLocalAdministrator: false,
    });
  } finally {
    await handle?.close().catch(() => {});
  }
}
