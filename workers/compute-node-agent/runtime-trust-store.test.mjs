import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, generateKeyPairSync } from "node:crypto";

const POSIX_ONLY = { skip: process.platform === "win32" ? "Native Windows ACL support is not implemented" : false };\nconst temporaryConfig = await mkdtemp(path.join(os.tmpdir(), "axyron-runtime-trust-test-"));
process.env.AXYRON_COMPUTE_CONFIG_DIR = temporaryConfig;
const {
  provisionRuntimeTrustAnchor,
  loadRuntimeTrustAnchor,
  RUNTIME_TRUST_PATH,
} = await import("./src/runtime-trust-store.mjs");

function keyFixture() {
  const { publicKey } = generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const fingerprintSha256 = createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" })).digest("hex");
  return { publicKeyPem, fingerprintSha256 };
}

test("provisions an Ed25519 anchor only after independent fingerprint confirmation", POSIX_ONLY, async (t) => {
  t.after(() => rm(temporaryConfig, { recursive: true, force: true }));
  const fixture = keyFixture();
  const result = await provisionRuntimeTrustAnchor({
    ...fixture,
    expectedFingerprintSha256: fixture.fingerprintSha256,
    confirmationFingerprintSha256: fixture.fingerprintSha256,
  });
  assert.equal(result.trusted, true);
  assert.equal(result.fingerprintSha256, fixture.fingerprintSha256);
  const loaded = await loadRuntimeTrustAnchor();
  assert.equal(loaded.trusted, true);
  assert.equal(loaded.publicKeyPem, fixture.publicKeyPem);
});

test("rejects a fingerprint that does not match the supplied public key", POSIX_ONLY, async () => {
  const fixture = keyFixture();
  const result = await provisionRuntimeTrustAnchor({
    ...fixture,
    expectedFingerprintSha256: "0".repeat(64),
    confirmationFingerprintSha256: "0".repeat(64),
  });
  assert.equal(result.trusted, false);
  assert.equal(result.reason, "runtime_trust_fingerprint_does_not_match_key");
});

test("rejects provisioning without explicit matching confirmation", POSIX_ONLY, async () => {
  const fixture = keyFixture();
  const result = await provisionRuntimeTrustAnchor({
    ...fixture,
    expectedFingerprintSha256: fixture.fingerprintSha256,
    confirmationFingerprintSha256: "0".repeat(64),
  });
  assert.equal(result.trusted, false);
  assert.equal(result.reason, "runtime_trust_fingerprint_confirmation_mismatch");
});

test("refuses to overwrite an already provisioned trust anchor", POSIX_ONLY, async () => {
  const fixture = keyFixture();
  const first = await provisionRuntimeTrustAnchor({
    ...fixture,
    expectedFingerprintSha256: fixture.fingerprintSha256,
    confirmationFingerprintSha256: fixture.fingerprintSha256,
  });
  assert.equal(first.trusted, true);
  const secondFixture = keyFixture();
  const second = await provisionRuntimeTrustAnchor({
    ...secondFixture,
    expectedFingerprintSha256: secondFixture.fingerprintSha256,
    confirmationFingerprintSha256: secondFixture.fingerprintSha256,
  });
  assert.equal(second.trusted, false);
  assert.equal(second.reason, "runtime_trust_anchor_already_provisioned");
});

test("loads fail-closed when no anchor exists", POSIX_ONLY, async () => {
  await rm(RUNTIME_TRUST_PATH, { force: true });
  const result = await loadRuntimeTrustAnchor();
  assert.equal(result.trusted, false);
  assert.equal(result.reason, "runtime_trust_anchor_not_provisioned");
});
