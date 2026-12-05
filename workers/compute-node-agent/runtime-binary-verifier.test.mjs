import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, symlink, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { verifyLocalRuntimeBinary } from "./src/runtime-binary-verifier.mjs";

const posixOnly = { skip: process.platform === "win32" ? "POSIX permission metadata is unavailable on Windows" : false };

async function fixture(t, bytes = Buffer.from("#!/bin/sh\nexit 0\n")) {
  const root = await mkdtemp(path.join(os.tmpdir(), "axyron-runtime-verifier-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const executablePath = path.join(root, "runtime");
  await writeFile(executablePath, bytes, { mode: 0o700 });
  await chmod(executablePath, 0o700);
  return {
    executablePath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    runtime: "llama.cpp",
  };
}

test("verifies a locally pinned runtime binary without authorizing execution", posixOnly, async (t) => {
  const policy = await fixture(t);
  const result = await verifyLocalRuntimeBinary(policy);
  assert.equal(result.verified, true);
  assert.equal(result.launchAllowed, false);
  assert.equal(result.status, "runtime_binary_verified_not_executable");
  assert.equal(result.sha256, policy.sha256);
});

test("rejects a runtime digest mismatch", posixOnly, async (t) => {
  const policy = await fixture(t);
  policy.sha256 = "0".repeat(64);
  const result = await verifyLocalRuntimeBinary(policy);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "runtime_digest_mismatch");
});

test("rejects symlinked runtime paths", posixOnly, async (t) => {
  const policy = await fixture(t);
  const linkPath = path.join(path.dirname(policy.executablePath), "runtime-link");
  await symlink(policy.executablePath, linkPath);
  policy.executablePath = linkPath;
  const result = await verifyLocalRuntimeBinary(policy);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "runtime_path_not_canonical_or_contains_symlink");
});

test("rejects group- or world-writable runtime binaries", posixOnly, async (t) => {
  const policy = await fixture(t);
  await chmod(policy.executablePath, 0o777);
  const result = await verifyLocalRuntimeBinary(policy);
  assert.equal(result.verified, false);
  assert.equal(result.reason, "runtime_writable_by_group_or_world");
});

test("rejects missing or untrusted runtime policy fields", async () => {
  const result = await verifyLocalRuntimeBinary({
    runtime: "llama.cpp",
    executablePath: "/usr/bin/true",
    sha256: "a".repeat(64),
    command: "/bin/sh",
  });
  assert.equal(result.verified, false);
  assert.equal(result.reason, "trusted_runtime_policy_invalid");
});

test("rejects Windows until native Authenticode and ACL verification exists", async () => {
  // The production function uses the actual host platform; this assertion
  // documents the required fail-closed behavior without spoofing that value.
  if (process.platform === "win32") {
    const result = await verifyLocalRuntimeBinary({
      runtime: "llama.cpp",
      executablePath: "C:\\runtime.exe",
      sha256: "a".repeat(64),
    });
    assert.equal(result.reason, "windows_native_signature_verifier_required");
  }
});
