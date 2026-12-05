import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 8_000;
const MAX_OUTPUT_BYTES = 256 * 1024;

async function run(command, args) {
  try {
    const { stdout } = await execFileAsync(command, args, {
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
      encoding: "utf8",
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

function parseNvidiaCsv(output) {
  if (!output) return [];
  return output.split(/\r?\n/).map((line) => {
    const parts = line.split(",").map((part) => part.trim());
    if (parts.length < 5 || !parts[0] || parts[0].includes("N/A")) return null;
    const number = (value) => {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    };
    return {
      vendor: "nvidia",
      name: parts[0],
      vramMiB: number(parts[1]),
      driverVersion: parts[2] || null,
      temperatureC: number(parts[3]),
      utilizationPercent: number(parts[4]),
    };
  }).filter(Boolean);
}

async function detectNvidia() {
  const output = await run("nvidia-smi", [
    "--query-gpu=name,memory.total,driver_version,temperature.gpu,utilization.gpu",
    "--format=csv,noheader,nounits",
  ]);
  return parseNvidiaCsv(output);
}

async function detectWindowsDisplayAdapters() {
  if (process.platform !== "win32") return [];
  const script = "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json -Compress";
  const output = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  if (!output) return [];
  try {
    const parsed = JSON.parse(output);
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    return rows.filter((row) => row?.Name).map((row) => ({
      vendor: "unknown",
      name: String(row.Name).slice(0, 160),
      // Win32_AdapterRAM is a 32-bit value on some Windows versions and can overflow.
      vramMiB: Number.isFinite(Number(row.AdapterRAM)) && Number(row.AdapterRAM) > 0
        ? Math.round(Number(row.AdapterRAM) / (1024 * 1024))
        : null,
      driverVersion: row.DriverVersion ? String(row.DriverVersion).slice(0, 80) : null,
      temperatureC: null,
      utilizationPercent: null,
      source: "windows-wmi",
    }));
  } catch {
    return [];
  }
}

async function detectMacDisplays() {
  if (process.platform !== "darwin") return [];
  const output = await run("system_profiler", ["SPDisplaysDataType", "-json"]);
  if (!output) return [];
  try {
    const data = JSON.parse(output);
    const displays = data?.SPDisplaysDataType;
    if (!Array.isArray(displays)) return [];
    return displays.filter((item) => item?._name).map((item) => ({
      vendor: "unknown",
      name: String(item._name).slice(0, 160),
      vramMiB: null,
      driverVersion: null,
      temperatureC: null,
      utilizationPercent: null,
      source: "system-profiler",
    }));
  } catch {
    return [];
  }
}

async function detectRocm() {
  if (process.platform !== "linux") return [];
  const output = await run("rocm-smi", ["--showproductname", "--showmeminfo", "vram", "--json"]);
  if (!output) return [];
  try {
    const data = JSON.parse(output);
    const rows = Object.entries(data).filter(([key, value]) => /card\d+/i.test(key) && value && typeof value === "object");
    return rows.map(([key, value]) => {
      const entries = Object.entries(value);
      const name = entries.find(([field]) => /product.?name/i.test(field))?.[1];
      const memory = entries.find(([field]) => /vram.*total|total.*vram/i.test(field))?.[1];
      const bytes = Number(String(memory ?? "").replace(/[^\d.]/g, ""));
      return {
        vendor: "amd",
        name: typeof name === "string" ? name.slice(0, 160) : key,
        vramMiB: Number.isFinite(bytes) && bytes > 0 ? Math.round(bytes / (1024 * 1024)) : null,
        driverVersion: null,
        temperatureC: null,
        utilizationPercent: null,
        source: "rocm-smi",
      };
    });
  } catch {
    return [];
  }
}

export async function collectHardwareProfile() {
  const nvidia = await detectNvidia();
  const windows = nvidia.length ? [] : await detectWindowsDisplayAdapters();
  const mac = nvidia.length || windows.length ? [] : await detectMacDisplays();
  const amd = nvidia.length ? [] : await detectRocm();
  const gpus = nvidia.length ? nvidia : [...amd, ...windows, ...mac];
  const cpus = os.cpus();
  return {
    schemaVersion: 1,
    collectedAt: new Date().toISOString(),
    operatingSystem: {
      platform: process.platform,
      release: os.release(),
      architecture: process.arch,
    },
    cpu: {
      model: cpus[0]?.model ?? "unknown",
      logicalCores: cpus.length,
    },
    memory: {
      totalBytes: os.totalmem(),
      freeBytes: os.freemem(),
    },
    gpus,
    detection: {
      gpuDetected: gpus.length > 0,
      gpuTelemetryAvailable: gpus.some((gpu) => gpu.temperatureC !== null || gpu.utilizationPercent !== null),
      limitations: gpus.length ? [] : ["No supported GPU telemetry utility or display adapter was detected."],
    },
  };
}
