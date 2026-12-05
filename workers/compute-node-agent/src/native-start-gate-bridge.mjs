import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { attachStoppedChildToCgroup } from "./linux-stopped-child-attach.mjs";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function withTimeout(promise, timeoutMs, code) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error(code), { code })), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function parseGateRecord(line, helperPid) {
  if (typeof line !== "string" || Buffer.byteLength(line, "utf8") > 256) fail("compute_start_gate_record_invalid");
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    fail("compute_start_gate_record_invalid_json");
  }
  const keys = Object.keys(value ?? {}).sort();
  if (keys.join(",") !== "parentPid,pid,releaseSupported,state"
    || value.state !== "stopped"
    || value.releaseSupported !== false
    || !Number.isSafeInteger(value.pid) || value.pid < 2
    || value.parentPid !== helperPid) {
    fail("compute_start_gate_record_schema_invalid");
  }
  return Object.freeze({ pid: value.pid, parentPid: value.parentPid });
}

function assertGateProcess(gateProcess) {
  if (!gateProcess || !Number.isSafeInteger(gateProcess.pid) || gateProcess.pid < 2
    || !gateProcess.stdout || typeof gateProcess.stdout.on !== "function"
    || !gateProcess.stdin || typeof gateProcess.stdin.write !== "function"
    || typeof gateProcess.stdin.end !== "function"
    || typeof gateProcess.once !== "function"
    || typeof gateProcess.kill !== "function") {
    fail("compute_native_start_gate_process_required");
  }
}

async function readGateRecord(gateProcess, timeoutMs) {
  const lines = createInterface({ input: gateProcess.stdout, crlfDelay: Infinity });
  try {
    const iterator = lines[Symbol.asyncIterator]();
    const next = await withTimeout(iterator.next(), timeoutMs, "compute_native_start_gate_timeout");
    if (next.done) fail("compute_native_start_gate_exited_before_ready");
    return parseGateRecord(next.value, gateProcess.pid);
  } finally {
    lines.close();
  }
}

function waitForExit(gateProcess, timeoutMs) {
  if (gateProcess.exitCode !== null || gateProcess.signalCode !== null) {
    return Promise.resolve({ code: gateProcess.exitCode, signal: gateProcess.signalCode });
  }
  return withTimeout(new Promise((resolve, reject) => {
    gateProcess.once("error", reject);
    gateProcess.once("close", (code, signal) => resolve({ code, signal }));
  }), timeoutMs, "compute_native_start_gate_shutdown_timeout");
}

async function abortGate(gateProcess, timeoutMs) {
  if (gateProcess.exitCode !== null || gateProcess.signalCode !== null) return;
  let writeError;
  try {
    await new Promise((resolve, reject) => {
      gateProcess.stdin.write("A\\n", "utf8", (error) => error ? reject(error) : resolve());
    });
    gateProcess.stdin.end();
  } catch (error) {
    writeError = error;
    // Closing the helper triggers PR_SET_PDEATHSIG in the inert child.
    gateProcess.kill("SIGKILL");
  }

  let result;
  try {
    result = await waitForExit(gateProcess, timeoutMs);
  } catch {
    gateProcess.kill("SIGKILL");
    result = await waitForExit(gateProcess, Math.min(timeoutMs, 2_000));
  }
  if (writeError) fail("compute_native_start_gate_abort_channel_failed");
  if (result.code !== 0 || result.signal !== null) fail("compute_native_start_gate_abort_not_clean");
}

/**
 * Coordinate an already-started, trusted native Linux start-gate process.
 * The helper binary is deliberately launched by a separate trusted installer/
 * bootstrap; this function never accepts a binary path or remote command.
 * It attaches the inert child, then aborts/reaps it. No workload is released.
 */
export async function attachAndAbortNativeStartGate({
  gateProcess,
  manager,
  budget,
  timeoutMs = 5_000,
} = {}) {
  if (process.platform !== "linux") fail("compute_native_start_gate_linux_only");
  assertGateProcess(gateProcess);
  if (!manager || typeof manager.provision !== "function"
    || typeof manager.inspect !== "function" || typeof manager.destroyEmpty !== "function") {
    fail("compute_cgroup_manager_required");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 250 || timeoutMs > 30_000) fail("compute_start_gate_timeout_invalid");

  let record;
  try {
    record = await readGateRecord(gateProcess, timeoutMs);
  } catch (error) {
    try {
      await abortGate(gateProcess, timeoutMs);
    } catch {
      // If the helper cannot be reached, its PDEATHSIG remains the child cleanup boundary.
    }
    throw error;
  }
  const jobId = randomUUID();
  let provisioned;
  let attached = false;
  let abortCompleted = false;
  let primaryError;

  try {
    provisioned = await manager.provision(jobId, budget);
    const result = await attachStoppedChildToCgroup({
      manager,
      cgroupName: provisioned.cgroupName,
      pid: record.pid,
      expectedParentPid: record.parentPid,
    });
    if (!result.attached || !result.childRemainsStopped || result.resumeAllowed !== false) {
      fail("compute_native_start_gate_attach_not_verified");
    }
    attached = true;
    await abortGate(gateProcess, timeoutMs);
    abortCompleted = true;

    const finalGroup = await manager.inspect(provisioned.cgroupName);
    if (finalGroup.processAttached) fail("compute_native_start_gate_child_not_reaped_from_cgroup");
    await manager.destroyEmpty(provisioned.cgroupName);

    return Object.freeze({
      jobId,
      helperPid: record.parentPid,
      childPid: record.pid,
      cgroupName: provisioned.cgroupName,
      cgroupLimitsReadbackVerified: provisioned.readbackVerified === true,
      childAttachedAndVerified: attached,
      childAbortedAndReaped: abortCompleted,
      workloadExecuted: false,
      launchAllowed: false,
      status: "start_gate_attach_abort_verified_not_executable",
    });
  } catch (error) {
    primaryError = error;
    try {
      await abortGate(gateProcess, timeoutMs);
      abortCompleted = true;
    } catch {
      // The helper's PDEATHSIG is the final child cleanup if this supervisor exits.
    }
    if (provisioned) {
      try {
        const state = await manager.inspect(provisioned.cgroupName);
        if (!state.processAttached) await manager.destroyEmpty(provisioned.cgroupName);
      } catch {
        // Never remove a populated or uncertain cgroup; leave it for operator recovery.
      }
    }
    throw primaryError;
  }
}
