import test from "node:test";
import assert from "node:assert/strict";
import {
  parseProcStatIdentity,
  parseProcStatusIdentity,
} from "./src/linux-stopped-child-attach.mjs";

test("proc stat parser handles spaces and closing parentheses in comm", () => {
  const tail = ["T", "7", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0", "987654", "0"].join(" ");
  const parsed = parseProcStatIdentity("321 (worker ) with spaces) " + tail);
  assert.deepEqual(parsed, {
    pid: 321,
    state: "T",
    parentPid: 7,
    startTime: "987654",
  });
});

test("proc stat parser rejects incomplete identity", () => {
  assert.throws(() => parseProcStatIdentity("321 (worker) T 7"), {
    code: "compute_proc_stat_fields_invalid",
  });
});

test("proc status parser reads state, parent and real uid", () => {
  const parsed = parseProcStatusIdentity([
    "Name:\tworker",
    "State:\tT (stopped)",
    "PPid:\t7",
    "Uid:\t1000\t1000\t1000\t1000",
  ].join("\n"));
  assert.deepEqual(parsed, { state: "T", parentPid: 7, uid: 1000 });
});

test("proc status parser rejects missing uid", () => {
  assert.throws(() => parseProcStatusIdentity("State:\tT\nPPid:\t7"), {
    code: "compute_proc_status_fields_invalid",
  });
});
