import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, chmod, lstat, readFile, rm } from "node:fs/promises";
import { createPublicKey, verify } from "node:crypto";
import { getDeviceIdentityStatus, signDevicePayload } from "./src/device-identity.mjs";

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "axyron-device-identity-"));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("device identity is generated once and private material is never returned by status", async (t) => {
  const directory = await temporaryDirectory(t);
  const first = await getDeviceIdentityStatus({ directory, createIfMissing: true });
  const second = await getDeviceIdentityStatus({ directory });
  assert.equal(first.provisioned, true);
  assert.equal(first.algorithm, "Ed25519");
  assert.equal(first.fingerprintSha256, second.fingerprintSha256);
  assert.equal(first.privateKeyExported, false);
  assert.equal(Object.hasOwn(first, "privateKeyDerBase64"), false);\n  assert.equal(Object.hasOwn(first, "privateKey"), false);
  const info = await lstat(path.join(directory, "device-identity.json"));
  assert.equal(info.isFile(), true);
  assert.equal(info.nlink, 1);
  assert.equal(info.mode & 0o077, 0);
});

test("device payload signatures verify with the published Ed25519 key", async (t) => {
  const directory = await temporaryDirectory(t);
  const identity = await getDeviceIdentityStatus({ directory, createIfMissing: true });
  const payload = { challengeId: "challenge-123", nonce: "nonce-value", issuedAt: "2026-12-05T00:00:00.000Z" };
  const signed = await signDevicePayload(payload, { directory });
  const publicKey = createPublicKey(identity.publicKeyPem);
  const bytes = Buffer.from("AXYRON-COMPUTE-DEVICE-IDENTITY-V1\n" + '{"challengeId":"challenge-123","issuedAt":"2026-12-05T00:00:00.000Z","nonce":"nonce-value"}', "utf8");
  assert.equal(verify(null, bytes, publicKey, Buffer.from(signed.signatureBase64Url, "base64url")), true);
  assert.equal(signed.fingerprintSha256, identity.fingerprintSha256);
});

test("device identity rejects non-canonical or malformed stored records", async (t) => {
  const directory = await temporaryDirectory(t);
  await getDeviceIdentityStatus({ directory, createIfMissing: true });
  const filePath = path.join(directory, "device-identity.json");
  const raw = await readFile(filePath, "utf8");
  await (await import("node:fs/promises")).writeFile(filePath, raw + "\n", { mode: 0o600 });
  await assert.rejects(getDeviceIdentityStatus({ directory }), /json_not_canonical/);
});

test("device identity fails closed on group or world accessible directory permissions", async (t) => {
  const directory = await temporaryDirectory(t);
  await chmod(directory, 0o755);
  await assert.rejects(getDeviceIdentityStatus({ directory, createIfMissing: true }), /directory_security_check_failed/);
});
