import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { assertOriginalChildReaped } from "./src/native-start-gate-bridge.mjs";

function procStat(pid, startTime) {
  const fields = ["S", "1", ...Array(17).fill("0"), String(startTime)];
  return String(pid) + " (axyron-test-child) " + fields.join(" ") + "\n";
}

test("native gate reap check accepts an absent original PID", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-proc-"));
  try {
    const result = await assertOriginalChildReaped({ pid: 12345, startTime: "900", procRoot: root });
    assert.equal(result.reaped, true);
    assert.equal(result.reason, "original_pid_absent");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native gate reap check rejects the same process still present", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-proc-"));
  try {
    await mkdir(path.join(root, "12345"));
    await writeFile(path.join(root, "12345", "stat"), procStat(12345, 900));
    await assert.rejects(
      assertOriginalChildReaped({ pid: 12345, startTime: "900", procRoot: root }),
      { code: "compute_native_start_gate_child_still_exists" },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native gate reap check accepts PID reuse only with a different starttime", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-proc-"));
  try {
    await mkdir(path.join(root, "12345"));
    await writeFile(path.join(root, "12345", "stat"), procStat(12345, 901));
    const result = await assertOriginalChildReaped({ pid: 12345, startTime: "900", procRoot: root });
    assert.equal(result.reaped, true);
    assert.equal(result.reason, "pid_reused_by_different_process");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("native gate reap check rejects a malformed starttime", async () => {
  await assert.rejects(
    assertOriginalChildReaped({ pid: 12345, startTime: "not-a-number", procRoot: "/proc" }),
    { code: "compute_native_start_gate_child_identity_invalid" },
  );
});
