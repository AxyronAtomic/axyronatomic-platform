import test from "node:test";
import assert from "node:assert/strict";
import { calculateCgroupLimits } from "./src/cgroup-resource-manager.mjs";

test("calculates bounded cgroup v2 CPU, memory and process controls", () => {
  assert.deepEqual(calculateCgroupLimits({ cpuPercent: 25, memoryMb: 2048, pidsMax: 64 }), {
    "cpu.max": "25000 100000",
    "memory.max": String(2048 * 1024 * 1024),
    "pids.max": "64",
  });
});

test("rejects invalid resource budgets and unknown fields", () => {
  assert.throws(() => calculateCgroupLimits({ cpuPercent: 0, memoryMb: 2048, pidsMax: 64 }), /cpu_budget_invalid/);
  assert.throws(() => calculateCgroupLimits({ cpuPercent: 50, memoryMb: 2048, pidsMax: 64, command: "sh" }), /budget_fields_invalid/);
  assert.throws(() => calculateCgroupLimits({ cpuPercent: 50, memoryMb: 128, pidsMax: 64 }), /memory_budget_invalid/);
  assert.throws(() => calculateCgroupLimits({ cpuPercent: 50, memoryMb: 2048, pidsMax: 0 }), /pids_budget_invalid/);
});

test("rejects unsafe CPU periods", () => {
  assert.throws(
    () => calculateCgroupLimits({ cpuPercent: 50, memoryMb: 1024, pidsMax: 32 }, { cpuPeriodMicros: 1 }),
    /cpu_period_invalid/,
  );
});
