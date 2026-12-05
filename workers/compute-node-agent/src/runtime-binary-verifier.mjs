import path from "node:path";
import { constants } from "node:fs";
import { open, lstat, realpath } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";

const SHA256_PATTERN = /^[a-f0-9]{64}$/i;
const RUNTIMES = new Set(["llama.cpp", "vllm"]);
const DEFAULT_MAX_RUNTIME_BYTES = 512 * 1024 * 1024;

function reject(reason) {
  return {
    verified: false,
    launchAllowed: false,
    status: "rejected",
    reason,
  };
}

function validPolicy(policy) {
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) return false;
  const keys = Object.keys(policy);
  if (keys.some((key) => !["runtime", "executablePath", "sha256", "maxBytes", "expectedUid"].includes(key))) return false;
  if (!keys.includes("runtime") || !keys.includes("executablePath") || !keys.includes("sha256")) return false;
  if (!RUNTIMES.has(policy.runtime)) return false;
  if (typeof policy.executablePath !== "string" || !path.isAbsolute(policy.executablePath)) return false;
  if (path.resolve(policy.executablePath) !== policy.executablePath) return false;
  if (typeof policy.sha256 !== "string" || !SHA256_PATTERN.test(policy.sha256)) return false;
  const maxBytes = policy.maxBytes ?? DEFAULT_MAX_RUNTIME_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > DEFAULT_MAX_RUNTIME_BYTES) return false;
  if (policy.expectedUid !== undefined && (!Number.isSafeInteger(policy.expectedUid) || policy.expectedUid < 0)) return false;
  return true;
}

async function hashExecutable(handle, maxBytes) {
  const before = await handle.stat({ bigint: true });
  if (!before.isFile()) throw new Error("runtime_not_regular_file");
  if (before.size < 1n || before.size > BigInt(maxBytes)) throw new Error("runtime_size_out_of_policy");

  const mode = Number(before.mode & 0o777n);
  if ((mode & 0o111) === 0) throw new Error("runtime_not_executable");
  if ((mode & 0o022) !== 0) throw new Error("runtime_writable_by_group_or_world");

  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  let position = 0;
  while (true) {
    const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
    if (bytesRead === 0) break;
    hash.update(chunk.subarray(0, bytesRead));
    position += bytesRead;
    if (position > Number(before.size)) throw new Error("runtime_grew_during_verification");
  }

  const after = await handle.stat({ bigint: true });
  if (BigInt(position) !== before.size
    || before.dev !== after.dev
    || before.ino !== after.ino
    || before.size !== after.size
    || before.mtimeNs !== after.mtimeNs
    || before.ctimeNs !== after.ctimeNs
    || before.mode !== after.mode
    || before.uid !== after.uid) {
    throw new Error("runtime_changed_during_verification");
  }
  return hash.digest("hex");
}

/**
 * Verifies a locally provisioned runtime binary against a digest supplied by
 * a trusted installer/configuration channel. Never accepts paths or digests
 * from a job envelope. Verification is diagnostic and never executes the file.
 */
export async function verifyLocalRuntimeBinary(policy, {
  platform = process.platform,
} = {}) {
  if (!validPolicy(policy)) return reject("trusted_runtime_policy_invalid");

  // Windows ACL and Authenticode verification require a native verifier.
  // Do not mistake Node's POSIX mode emulation for Windows security metadata.
  if (platform === "win32") return reject("windows_native_signature_verifier_required");

  const maxBytes = policy.maxBytes ?? DEFAULT_MAX_RUNTIME_BYTES;
  let handle;
  try {
    const resolved = await realpath(policy.executablePath);
    if (resolved !== policy.executablePath) return reject("runtime_path_not_canonical_or_contains_symlink");

    const pathInfo = await lstat(policy.executablePath);
    if (!pathInfo.isFile() || pathInfo.isSymbolicLink()) return reject("runtime_not_regular_file");

    handle = await open(policy.executablePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    const openedInfo = await handle.stat({ bigint: true });
    if (policy.expectedUid !== undefined && openedInfo.uid !== BigInt(policy.expectedUid)) {
      return reject("runtime_owner_mismatch");
    }

    const digest = await hashExecutable(handle, maxBytes);
    const expected = Buffer.from(policy.sha256, "hex");
    const actual = Buffer.from(digest, "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return reject("runtime_digest_mismatch");
    }

    return {
      verified: true,
      launchAllowed: false,
      status: "runtime_binary_verified_not_executable",
      runtime: policy.runtime,
      sha256: digest,
      sizeBytes: Number(openedInfo.size),
      ownerUid: Number(openedInfo.uid),
      reason: "The local runtime bytes match the independently provisioned digest. This does not pin the policy source, prevent later replacement, establish sandbox isolation or authorize execution.",
    };
  } catch (error) {
    return reject(error instanceof Error ? error.message : "runtime_verification_failed");
  } finally {
    await handle?.close().catch(() => {});
  }
}

export const RUNTIME_BINARY_MAX_BYTES = DEFAULT_MAX_RUNTIME_BYTES;
