import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createHash,
  generateKeyPairSync,
  sign,
} from "node:crypto";

const POSIX_ONLY = { skip: process.platform === "win32" ? "Native Windows ACL support is not implemented" : false };
const configDirectory = await mkdtemp(path.join(os.tmpdir(), "axyron-trust-rotation-"));
process.env.AXYRON_COMPUTE_CONFIG_DIR = configDirectory;
const {
  provisionRuntimeTrustAnchor,
  loadRuntimeTrustAnchor,
  rotateRuntimeTrustAnchor,
  revokeRuntimeTrustAnchor,
} = await import("./src/runtime-trust-store.mjs");

const CONTEXT = "AXYRON-COMPUTE-TRUST-TRANSITION-V1\n";
const canonicalJson = (value) => value === null || typeof value !== "object"
  ? JSON.stringify(value)
  : Array.isArray(value)
    ? "[" + value.map(canonicalJson).join(",") + "]"
    : "{" + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";

function keyPair() {
  const pair = generateKeyPairSync("ed25519");
  const publicKeyPem = pair.publicKey.export({ type: "spki", format: "pem" });
  const fingerprintSha256 = createHash("sha256")
    .update(pair.publicKey.export({ type: "spki", format: "der" })).digest("hex");
  return { ...pair, publicKeyPem, fingerprintSha256 };
}

function signedTransition({ action, from, to, generation }) {
  const now = new Date();
  const payload = {
    schemaVersion: 1,
    action,
    fromFingerprintSha256: from.fingerprintSha256,
    toPublicKeyPem: action === "rotate" ? to.publicKeyPem : null,
    toFingerprintSha256: action === "rotate" ? to.fingerprintSha256 : null,
    generation,
    issuedAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
  };
  const signature = sign(null, Buffer.from(CONTEXT + canonicalJson(payload)), from.privateKey).toString("base64");
  return canonicalJson({ ...payload, signature });
}

test("rotates only through old-key authorization and permanently revokes the active trust anchor", POSIX_ONLY, async (t) => {
  t.after(() => rm(configDirectory, { recursive: true, force: true }));
  const first = keyPair();
  const provisioned = await provisionRuntimeTrustAnchor({
    publicKeyPem: first.publicKeyPem,
    expectedFingerprintSha256: first.fingerprintSha256,
    confirmationFingerprintSha256: first.fingerprintSha256,
  });
  assert.equal(provisioned.trusted, true);
  assert.equal(provisioned.generation, 1);

  const second = keyPair();
  const rotation = signedTransition({ action: "rotate", from: first, to: second, generation: 2 });
  const rotated = await rotateRuntimeTrustAnchor(rotation, {
    confirmationFingerprintSha256: second.fingerprintSha256,
  });
  assert.equal(rotated.trusted, true);
  assert.equal(rotated.generation, 2);
  assert.equal(rotated.fingerprintSha256, second.fingerprintSha256);

  const replay = await rotateRuntimeTrustAnchor(rotation, {
    confirmationFingerprintSha256: second.fingerprintSha256,
  });
  assert.equal(replay.trusted, false);

  const revocation = signedTransition({ action: "revoke", from: second, to: null, generation: 3 });
  const revoked = await revokeRuntimeTrustAnchor(revocation);
  assert.equal(revoked.trusted, false);
  assert.equal(revoked.status, "revoked");
  assert.equal(revoked.generation, 3);

  const loaded = await loadRuntimeTrustAnchor();
  assert.equal(loaded.trusted, false);
  assert.equal(loaded.status, "revoked");
  assert.equal(loaded.reason, "runtime_trust_anchor_revoked");
});
