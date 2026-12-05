import path from "node:path";
import { constants } from "node:fs";
import { mkdir, open, readFile, realpath, lstat, rmdir, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";

const REQUIRED_CONTROLLERS = ["cpu", "memory", "pids"];
const CGROUP_ROOT_ENV = "AXYRON_COMPUTE_CGROUP_ROOT";
const MAX_CHILDREN = 128;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function parseTokens(value) {
  return value.trim().split(/\s+/).filter(Boolean).map((token) => token.replace(/^\+/, ""));
}

function validateBudget(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("compute_cgroup_budget_invalid");
  const allowed = ["cpuPercent", "memoryMb", "pidsMax"];
  if (Object.keys(input).some((key) => !allowed.includes(key))
    || allowed.some((key) => !Object.hasOwn(input, key))) fail("compute_cgroup_budget_fields_invalid");
  if (!Number.isInteger(input.cpuPercent) || input.cpuPercent < 1 || input.cpuPercent > 100) fail("compute_cgroup_cpu_budget_invalid");
  if (!Number.isInteger(input.memoryMb) || input.memoryMb < 256 || input.memoryMb > 131072) fail("compute_cgroup_memory_budget_invalid");
  if (!Number.isInteger(input.pidsMax) || input.pidsMax < 1 || input.pidsMax > 4096) fail("compute_cgroup_pids_budget_invalid");
  return Object.freeze({ cpuPercent: input.cpuPercent, memoryMb: input.memoryMb, pidsMax: input.pidsMax });
}

export function calculateCgroupLimits(budget, { cpuPeriodMicros = 100_000 } = {}) {
  const safe = validateBudget(budget);
  if (!Number.isInteger(cpuPeriodMicros) || cpuPeriodMicros < 1_000 || cpuPeriodMicros > 1_000_000) {
    fail("compute_cgroup_cpu_period_invalid");
  }
  const quota = Math.max(1_000, Math.floor(cpuPeriodMicros * safe.cpuPercent / 100));
  return Object.freeze({
    "cpu.max": quota + " " + cpuPeriodMicros,
    "memory.max": String(safe.memoryMb * 1024 * 1024),
    "pids.max": String(safe.pidsMax),
  });
}

async function writeControlFile(filePath, value) {
  let handle;
  try {
    handle = await open(filePath, constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0));
    await handle.writeFile(value + "\n", { encoding: "utf8" });
  } finally {
    await handle?.close();
  }
  // A successful write call is not treated as proof that the kernel applied
  // the requested ceiling. Read back each cgroup control before reporting it.
  const applied = await readControlFile(filePath);
  if (applied !== value) fail("compute_cgroup_limit_readback_mismatch:" + path.basename(filePath));
  return applied;
}

async function readControlFile(filePath) {
  return (await readFile(filePath, "utf8")).trim();
}

async function assertDelegatedRoot(rootPath) {
  if (typeof rootPath !== "string" || !path.isAbsolute(rootPath)) fail("compute_cgroup_root_must_be_absolute");
  const normalized = path.resolve(rootPath);
  if (normalized === "/sys/fs/cgroup" || normalized === "/") fail("compute_cgroup_root_refuses_system_root");
  const canonical = await realpath(normalized);
  if (canonical !== normalized) fail("compute_cgroup_root_symlink_not_allowed");
  const info = await lstat(canonical);
  if (!info.isDirectory() || info.isSymbolicLink()) fail("compute_cgroup_root_not_directory");
  if (typeof process.getuid !== "function" || info.uid !== process.getuid()) {
    fail("compute_cgroup_root_not_owned_by_agent_user");
  }
  if ((info.mode & 0o200) === 0) fail("compute_cgroup_root_not_owner_writable");
  if ((info.mode & 0o022) !== 0) fail("compute_cgroup_root_group_or_world_writable");
  const [availableText, enabledText] = await Promise.all([
    readControlFile(path.join(canonical, "cgroup.controllers")),
    readControlFile(path.join(canonical, "cgroup.subtree_control")),
  ]);
  const available = new Set(parseTokens(availableText));
  const enabled = new Set(parseTokens(enabledText));
  const missing = REQUIRED_CONTROLLERS.filter((name) => !available.has(name) || !enabled.has(name));
  if (missing.length) fail("compute_cgroup_controllers_not_delegated:" + missing.join(","));
  return { canonical, ownerUid: info.uid, available: [...available], enabled: [...enabled] };
}

export function createCgroupResourceManager({
  rootPath = process.env[CGROUP_ROOT_ENV],
  maxChildren = MAX_CHILDREN,
} = {}) {
  if (!Number.isInteger(maxChildren) || maxChildren < 1 || maxChildren > MAX_CHILDREN) {
    fail("compute_cgroup_max_children_invalid");
  }
  // Only this manager instance may inspect/remove groups it created. A name
  // matching our prefix is not proof of ownership after restart or collision.
  const ownedGroups = new Set();

  async function resolveRoot() {
    if (process.platform !== "linux") fail("compute_cgroup_v2_linux_only");
    return assertDelegatedRoot(rootPath);
  }

  async function preflight() {
    const root = await resolveRoot();
    return Object.freeze({
      platform: "linux",
      cgroupVersion: 2,
      preflightPassed: true,
      rootPath: root.canonical,
      controllersAvailable: root.available,
      controllersEnabledForChildren: root.enabled,
      processAttachmentSupported: false,
      launchAllowed: false,
      note: "Ownership and controller visibility checks passed. This does not prove the kernel will accept every operation; no process is attached and no workload is launched.",
    });
  }

  async function provision(jobId, budget) {
    if (typeof jobId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(jobId)) fail("compute_cgroup_job_id_invalid");
    const limits = calculateCgroupLimits(budget);
    const rootInfo = await resolveRoot();
    const root = rootInfo.canonical;
    const entries = await readdir(root, { withFileTypes: true });
    const ownedChildren = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith("axyron-job-"));
    if (ownedChildren.length >= maxChildren) fail("compute_cgroup_child_limit_reached");

    const directoryName = "axyron-job-" + randomUUID();
    const childPath = path.join(root, directoryName);
    await mkdir(childPath, { mode: 0o700 });
    try {
      const childRealPath = await realpath(childPath);
      if (childRealPath !== childPath) fail("compute_cgroup_child_path_changed");
      const childInfo = await lstat(childPath);
      if (!childInfo.isDirectory() || childInfo.isSymbolicLink()) fail("compute_cgroup_child_not_directory");
      if (childInfo.uid !== rootInfo.ownerUid) fail("compute_cgroup_child_wrong_owner");
      const appliedLimits = {};
      for (const [file, value] of Object.entries(limits)) {
        appliedLimits[file] = await writeControlFile(path.join(childPath, file), value);
      }
      const populated = await readControlFile(path.join(childPath, "cgroup.events"));
      if (!/^populated\s+0(?:\s|$)/m.test(populated)) fail("compute_cgroup_child_not_empty_after_setup");
      ownedGroups.add(directoryName);
      return Object.freeze({
        jobId,
        cgroupName: directoryName,
        limits: Object.freeze(appliedLimits),
        configured: true,
        readbackVerified: true,
        processAttached: false,
        launchAllowed: false,
        path: childPath,
      });
    } catch (error) {
      try {
        const events = await readControlFile(path.join(childPath, "cgroup.events"));
        if (/^populated\s+0(?:\s|$)/m.test(events)) await rmdir(childPath);
      } catch {
        // Leave an uncertain cgroup untouched for operator inspection.
      }
      throw error;
    }
  }

  async function inspect(cgroupName) {
    if (typeof cgroupName !== "string" || !/^axyron-job-[a-f0-9-]{36}$/i.test(cgroupName)) {
      fail("compute_cgroup_name_invalid");
    }
    if (!ownedGroups.has(cgroupName)) fail("compute_cgroup_group_not_owned_by_manager_instance");
    const rootInfo = await resolveRoot();
    const childPath = path.join(rootInfo.canonical, cgroupName);
    const childRealPath = await realpath(childPath);
    if (childRealPath !== childPath) fail("compute_cgroup_child_path_changed");
    const info = await lstat(childPath);
    if (!info.isDirectory() || info.isSymbolicLink()) fail("compute_cgroup_child_not_directory");
    if (info.uid !== rootInfo.ownerUid) fail("compute_cgroup_child_wrong_owner");
    const [cpu, memory, pids, events] = await Promise.all([
      readControlFile(path.join(childPath, "cpu.max")),
      readControlFile(path.join(childPath, "memory.max")),
      readControlFile(path.join(childPath, "pids.max")),
      readControlFile(path.join(childPath, "cgroup.events")),
    ]);
    return {
      cgroupName,
      cpuMax: cpu,
      memoryMax: memory,
      pidsMax: pids,
      events,
      processAttached: !/^populated\s+0(?:\s|$)/m.test(events),
    };
  }

  async function destroyEmpty(cgroupName) {
    const state = await inspect(cgroupName);
    if (state.processAttached) fail("compute_cgroup_refuses_to_remove_populated_group");
    const rootInfo = await resolveRoot();
    await rmdir(path.join(rootInfo.canonical, cgroupName));
    ownedGroups.delete(cgroupName);
    return { cgroupName, removed: true };
  }

  return Object.freeze({
    preflight,
    provision,
    inspect,
    destroyEmpty,
    capabilities: Object.freeze({
      platform: "linux",
      cgroupVersion: 2,
      controllers: REQUIRED_CONTROLLERS,
      attachesProcesses: false,
      terminatesProcesses: false,
      modifiesParentSubtreeControl: false,
      requiresExplicitDelegatedRoot: true,
      verifiesLimitReadback: true,
      launchAllowed: false,
      note: "Creates resource-limited empty cgroups only. It does not attach or execute processes, provide GPU throttling, or establish a complete sandbox.",
    }),
  });
}

export const CGROUP_ROOT_ENVIRONMENT_VARIABLE = CGROUP_ROOT_ENV;
