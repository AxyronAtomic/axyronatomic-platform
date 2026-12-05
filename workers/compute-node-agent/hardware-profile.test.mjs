import test from "node:test";
import assert from "node:assert/strict";
import { collectHardwareProfile } from "./src/hardware-profile.mjs";

test("hardware profile reports portable host metadata without exposing a hostname", async () => {
  const profile = await collectHardwareProfile();
  assert.equal(profile.schemaVersion, 1);
  assert.ok(profile.operatingSystem.platform);
  assert.ok(Number.isInteger(profile.cpu.logicalCores));
  assert.ok(profile.memory.totalBytes > 0);
  assert.ok(Array.isArray(profile.gpus));
  assert.equal(Object.hasOwn(profile, "hostname"), false);
});
