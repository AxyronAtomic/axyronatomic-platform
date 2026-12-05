import os from "node:os";
import path from "node:path";
import { access, readFile } from "node:fs/promises";
import { constants } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 2_000;
const MAX_OUTPUT_BYTES = 8 * 1024;
const CGROUP_ROOT = "/sys/fs/cgroup";
const REQUIRED_NAMESPACES = ["user", "mount", "pid", "network", "ipc", "uts"];

async function commandAvailable(command, args) {
  try {
    await execFileAsync(command, args, { timeout: COMMAND_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, encoding: "utf8" });
    return true;
  } catch {
    return false;
  }
}

async function readableFile(filePath) {
  try { await access(filePath, constants.R_OK); return true; } catch { return false; }
}

async function readText(filePath) {
  try { return await readFile(filePath, "utf8"); } catch { return null; }
}

async function inspectLinuxCgroup() {
  const controllersText = await readText(path.join(CGROUP_ROOT, "cgroup.controllers"));
  const controllers = controllersText?.trim().split(/\s+/).filter(Boolean) ?? [];
  const processCgroup = await readText("/proc/self/cgroup");
  const unifiedEntry = processCgroup?.split("\n").find((line) => line.startsWith("0::"));
  const relativePath = unifiedEntry?.slice(3) ?? null;
  const resolvedPath = relativePath === null ? null : path.resolve(CGROUP_ROOT, "." + relativePath);
  const insideRoot = resolvedPath === CGROUP_ROOT || resolvedPath?.startsWith(CGROUP_ROOT + "/");
  const currentPath = insideRoot ? resolvedPath : null;
  const [subtreeText, cpuMax, memoryMax, pidsMax, currentWritable] = currentPath
    ? await Promise.all([
      readText(path.join(currentPath, "cgroup.subtree_control")),
      readText(path.join(currentPath, "cpu.max")),
      readText(path.join(currentPath, "memory.max")),
      readText(path.join(currentPath, "pids.max")),
      access(currentPath, constants.R_OK | constants.W_OK).then(() => true).catch(() => false),
    ])
    : [null, null, null, null, false];
  const enabledForChildren = subtreeText?.trim().split(/\s+/).map((entry) => entry.replace(/^\+/, "")).filter(Boolean) ?? [];
  return {
    unifiedHierarchyAvailable: Boolean(controllersText && unifiedEntry),
    controllersAvailable: controllers,
    currentCgroupPathResolved: Boolean(currentPath),
    controllersEnabledForChildren: enabledForChildren,
    cpuLimitFileVisible: cpuMax !== null,
    memoryLimitFileVisible: memoryMax !== null,
    processLimitFileVisible: pidsMax !== null,
    currentCgroupWritableCandidate: currentWritable,
    delegationConfirmed: false,
    note: "Read/write access and visible controller files do not prove delegated controller ownership; no cgroup is created or modified.",
  };
}

export async function detectIsolationCapabilities() {
  if (process.platform === "linux") {
    const [bubblewrap, namespaceEntries, cgroup] = await Promise.all([
      commandAvailable("bwrap", ["--version"]),
      Promise.all(REQUIRED_NAMESPACES.map(async (name) => {
        const namespaceFile = name === "mount" ? "mnt" : name === "network" ? "net" : name;
        return { name, available: await readableFile("/proc/self/ns/" + namespaceFile) };
      })),
      inspectLinuxCgroup(),
    ]);
    const missingNamespaces = namespaceEntries.filter((entry) => !entry.available).map((entry) => entry.name);
    return {
      platform: "linux",
      isolationBackend: "bubblewrap+user-namespaces+cgroup-v2",
      bubblewrapAvailable: bubblewrap,
      namespaces: namespaceEntries,
      missingNamespaces,
      cgroup,
      executorReady: false,
      limitations: [
        ...(!bubblewrap ? ["bubblewrap_missing_or_unusable"] : []),
        ...(missingNamespaces.length ? ["required_namespace_not_visible"] : []),
        ...(!cgroup.unifiedHierarchyAvailable ? ["cgroup_v2_unified_hierarchy_unavailable"] : []),
        ...(!cgroup.currentCgroupWritableCandidate ? ["current_cgroup_not_writable"] : []),
        "Cgroup delegation has not been proven and no cgroup is created or configured.",
        "No audited executable mount profile, seccomp policy, runtime allowlist or process supervisor exists.",
      ],
    };
  }
  if (process.platform === "win32") {
    return {
      platform: "win32",
      isolationBackend: "windows-job-object+appcontainer",
      executorReady: false,
      limitations: [
        "A native helper is required to create and supervise Job Objects/AppContainer boundaries.",
        "No native helper or audited Windows sandbox is bundled.",
      ],
    };
  }
  if (process.platform === "darwin") {
    return {
      platform: "darwin",
      isolationBackend: "unsupported",
      executorReady: false,
      limitations: [
        "sandbox-exec is deprecated and is not accepted as a production isolation boundary.",
        "No supported macOS sandbox executor is implemented.",
      ],
    };
  }
  return {
    platform: process.platform || os.platform(),
    isolationBackend: "unsupported",
    executorReady: false,
    limitations: ["No isolation backend is supported for this platform."],
  };
}

function localClock(now, timezone) {
  const options = timezone === "local"
    ? { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }
    : { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  const parts = new Intl.DateTimeFormat("en-US", options).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const dayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(values.weekday);
  return { day: dayIndex, minute: Number(values.hour) * 60 + Number(values.minute) };
}

function isScheduleAllowed(schedule, now) {
  if (!Array.isArray(schedule?.windows) || schedule.windows.length === 0) return true;
  let current;
  try { current = localClock(now, schedule.timezone || "local"); } catch { return false; }
  if (current.day < 0) return false;
  return schedule.windows.some((window) => {
    const start = Number(window.start.slice(0, 2)) * 60 + Number(window.start.slice(3, 5));
    const end = Number(window.end.slice(0, 2)) * 60 + Number(window.end.slice(3, 5));
    if (start < end) return window.days.includes(current.day) && current.minute >= start && current.minute < end;
    const previousDay = (current.day + 6) % 7;
    return (window.days.includes(current.day) && current.minute >= start)
      || (window.days.includes(previousDay) && current.minute < end);
  });
}

export function evaluateRuntimeAdmission({ policy, hardwareProfile, now = new Date() }) {
  const blockers = [];
  if (!policy?.consent?.accepted || policy.enabled !== true) blockers.push("explicit_opt_in_required");
  if (!isScheduleAllowed(policy?.schedule, now)) blockers.push("outside_contributor_schedule");
  const gpus = Array.isArray(hardwareProfile?.gpus) ? hardwareProfile.gpus : [];
  if (gpus.length === 0) blockers.push("no_gpu_detected");
  for (const gpu of gpus) {
    if (!Number.isFinite(gpu.temperatureC)) blockers.push("gpu_temperature_telemetry_unavailable");
    else if (gpu.temperatureC >= policy.maxTemperatureC) blockers.push("gpu_temperature_limit_reached");
    if (!Number.isFinite(gpu.utilizationPercent)) blockers.push("gpu_utilization_telemetry_unavailable");
    else if (gpu.utilizationPercent > policy.maxGpuPercent) blockers.push("gpu_utilization_above_contributor_limit");
  }
  blockers.push("bandwidth_limit_not_enforceable_yet");
  blockers.push("gpu_utilization_limit_is_admission_only_not_a_hardware_throttle");
  blockers.push("runtime_executor_not_implemented");
  return {
    policyEligible: blockers.every((item) => item !== "runtime_executor_not_implemented"
      && item !== "bandwidth_limit_not_enforceable_yet"
      && item !== "gpu_utilization_limit_is_admission_only_not_a_hardware_throttle"),
    launchAllowed: false,
    blockers: [...new Set(blockers)],
    enforcement: {
      gpuUtilization: "telemetry_gate_only_no_throttle",
      gpuTemperature: "preflight_threshold_only_no_live_thermal_watchdog",
      bandwidth: "not_enforced",
      schedule: "local_admission_check",
      processIsolation: "not_available_until_audited_executor_exists",
    },
  };
}
