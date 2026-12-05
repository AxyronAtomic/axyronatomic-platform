import path from "node:path";
import { constants } from "node:fs";
import { open, readFile } from "node:fs/promises";

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

/**
 * Linux /proc/<pid>/stat has a parenthesized comm field that may contain spaces
 * and ')' characters. Parse fields only after its final closing parenthesis.
 */
export function parseProcStatIdentity(statText) {
  if (typeof statText !== "string") fail("compute_proc_stat_invalid");
  const close = statText.lastIndexOf(")");
  if (close < 0) fail("compute_proc_stat_invalid");
  const prefix = statText.slice(0, statText.indexOf("(")).trim();
  const fields = statText.slice(close + 1).trim().split(/\s+/);
  const pid = Number(prefix);
  const state = fields[0];
  const parentPid = Number(fields[1]);
  // The tail starts at field 3 (state); starttime is field 22.
  const startTime = fields[19];
  if (!Number.isSafeInteger(pid) || pid < 1
    || !["R", "S", "D", "Z", "T", "t", "W", "X", "x", "K", "P", "I"].includes(state)
    || !Number.isSafeInteger(parentPid) || parentPid < 0
    || !/^\d+$/.test(startTime || "")) {
    fail("compute_proc_stat_fields_invalid");
  }
  return Object.freeze({ pid, state, parentPid, startTime });
}

export function parseProcStatusIdentity(statusText) {
  if (typeof statusText !== "string") fail("compute_proc_status_invalid");
  const fields = new Map();
  for (const line of statusText.split("\n")) {
    const separator = line.indexOf(":");
    if (separator > 0) fields.set(line.slice(0, separator), line.slice(separator + 1).trim());
  }
  const state = fields.get("State")?.split(/\s+/)[0];
  const parentPid = Number(fields.get("PPid"));
  const uid = Number(fields.get("Uid")?.split(/\s+/)[0]);
  if (!state || !Number.isSafeInteger(parentPid) || parentPid < 0
    || !Number.isSafeInteger(uid) || uid < 0) {
    fail("compute_proc_status_fields_invalid");
  }
  return Object.freeze({ state, parentPid, uid });
}

async function readProcessIdentity(pid, procRoot) {
  const base = path.join(procRoot, String(pid));
  const [statText, statusText] = await Promise.all([
    readFile(path.join(base, "stat"), "utf8"),
    readFile(path.join(base, "status"), "utf8"),
  ]);
  const stat = parseProcStatIdentity(statText);
  const status = parseProcStatusIdentity(statusText);
  if (stat.pid !== pid || stat.parentPid !== status.parentPid) fail("compute_child_proc_identity_inconsistent");
  return Object.freeze({ ...stat, uid: status.uid });
}

/**
 * Attach an already-stopped direct child to a cgroup created by this manager.
 *
 * This function never sends SIGCONT and never launches a process. The caller
 * must create the child with an independent start gate (for example, a native
 * fork/pipe supervisor), keep it stopped, and must not resume it until a
 * separately audited sandbox and all runtime gates are in place.
 */
export async function attachStoppedChildToCgroup({
  manager,
  cgroupName,
  pid,
  rootPath = process.env.AXYRON_COMPUTE_CGROUP_ROOT,
  procRoot = "/proc",
  expectedParentPid = process.pid,
  expectedUid = typeof process.getuid === "function" ? process.getuid() : null,
} = {}) {
  if (process.platform !== "linux") fail("compute_stopped_child_attach_linux_only");
  if (!manager || typeof manager.inspect !== "function" || typeof manager.preflight !== "function") fail("compute_cgroup_manager_required");
  if (typeof rootPath !== "string" || !path.isAbsolute(rootPath)) fail("compute_cgroup_root_must_be_absolute");
  if (!Number.isSafeInteger(pid) || pid < 2 || pid === process.pid) fail("compute_child_pid_invalid");
  if (!Number.isSafeInteger(expectedParentPid) || expectedParentPid < 1) fail("compute_child_parent_pid_invalid");
  if (!Number.isSafeInteger(expectedUid) || expectedUid < 0) fail("compute_child_expected_uid_required");

  const rootEvidence = await manager.preflight();
  if (rootEvidence.platform !== "linux" || rootEvidence.cgroupVersion !== 2
    || rootEvidence.rootPath !== path.resolve(rootPath)) fail("compute_cgroup_root_does_not_match_manager");

  const beforeGroup = await manager.inspect(cgroupName);
  if (beforeGroup.processAttached) fail("compute_cgroup_not_empty_before_child_attach");

  const before = await readProcessIdentity(pid, procRoot);
  if (before.state !== "T" && before.state !== "t") fail("compute_child_must_be_stopped_before_attach");
  if (before.parentPid !== expectedParentPid) fail("compute_child_parent_mismatch");
  if (before.uid !== expectedUid) fail("compute_child_uid_mismatch");

  const cgroupPath = path.join(rootEvidence.rootPath, cgroupName);
  const controlPath = path.join(cgroupPath, "cgroup.procs");
  let handle;
  try {
    handle = await open(controlPath, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
    await handle.writeFile(String(pid) + "\n", "utf8");
  } finally {
    await handle?.close();
  }

  const [membersText, after] = await Promise.all([
    readFile(controlPath, "utf8"),
    readProcessIdentity(pid, procRoot),
  ]);
  const members = new Set(membersText.trim().split(/\s+/).filter(Boolean));
  if (!members.has(String(pid))) fail("compute_child_cgroup_membership_not_confirmed");
  if (after.startTime !== before.startTime || after.parentPid !== expectedParentPid
    || after.uid !== expectedUid || (after.state !== "T" && after.state !== "t")) {
    fail("compute_child_changed_or_resumed_during_attach");
  }
  const afterGroup = await manager.inspect(cgroupName);
  if (!afterGroup.processAttached) fail("compute_cgroup_population_not_confirmed");

  return Object.freeze({
    attached: true,
    pid,
    cgroupName,
    processState: after.state,
    startTime: after.startTime,
    cgroupMembershipVerified: true,
    childRemainsStopped: true,
    resumeAllowed: false,
    reason: "The stopped direct child is attached and verified. No signal was sent; execution remains blocked until sandbox and all independent gates are implemented.",
  });
}
