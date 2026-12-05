import test, { after } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import { mkdtemp, chmod, rm } from "node:fs/promises";

const policyDirectory = await mkdtemp(path.join(os.tmpdir(), "axyron-enrollment-policy-"));
process.env.AXYRON_COMPUTE_CONFIG_DIR = policyDirectory;
const { createDeviceEnrollmentProof, verifyDeviceEnrollmentProof } = await import("./src/enrollment-protocol.mjs");
const { getDeviceIdentityStatus } = await import("./src/device-identity.mjs");
const { acceptConsent, revokeConsent } = await import("./src/local-policy.mjs");
after(() => rm(policyDirectory, { recursive: true, force: true }));

const NOW = Date.parse("2026-12-05T20:00:00.000Z");

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "axyron-enrollment-"));
  await chmod(directory, 0o700);
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

function challenge(overrides = {}) {
  return {
    challengeId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
    nonce: Buffer.alloc(32, 7).toString("base64url"),
    issuedAt: new Date(NOW - 1000).toISOString(),
    expiresAt: new Date(NOW + 120000).toISOString(),
    audience: "axyron-compute-enrollment-v1",
    ...overrides,
  };
}

test("enrollment proof binds the Ed25519 device key to the exact server challenge", async (t) => {
  const directory = await temporaryDirectory(t);
  await getDeviceIdentityStatus({ directory, createIfMissing: true });
  await acceptConsent();
  const serverChallenge = challenge();
  const proof = await createDeviceEnrollmentProof(serverChallenge, { directory, now: NOW });
  const verified = verifyDeviceEnrollmentProof({ challenge: serverChallenge, proof, now: NOW });
  assert.equal(verified.verified, true);
  assert.equal(verified.challengeId, serverChallenge.challengeId);
  assert.equal(verified.deviceFingerprintSha256, proof.deviceFingerprintSha256);
  assert.equal(verified.publicKeyPem, proof.publicKeyPem);
});

test("enrollment proof rejects challenge substitution and signature tampering", async (t) => {
  const directory = await temporaryDirectory(t);
  await getDeviceIdentityStatus({ directory, createIfMissing: true });
  await acceptConsent();
  const serverChallenge = challenge();
  const proof = await createDeviceEnrollmentProof(serverChallenge, { directory, now: NOW });
  const substituted = challenge({ nonce: Buffer.alloc(32, 8).toString("base64url") });
  assert.equal(verifyDeviceEnrollmentProof({ challenge: substituted, proof, now: NOW }).verified, false);
  const tampered = { ...proof, signatureBase64Url: "A".repeat(86) };
  assert.equal(verifyDeviceEnrollmentProof({ challenge: serverChallenge, proof: tampered, now: NOW }).verified, false);
});

test("enrollment rejects expired, overlong, malformed and extra-field challenges", async (t) => {
  const directory = await temporaryDirectory(t);
  await getDeviceIdentityStatus({ directory, createIfMissing: true });
  await acceptConsent();
  const expired = challenge({ expiresAt: new Date(NOW - 1).toISOString() });
  await assert.rejects(createDeviceEnrollmentProof(expired, { directory, now: NOW }), /expired_or_out_of_window/);
  const overlong = challenge({ expiresAt: new Date(NOW + 6 * 60 * 1000).toISOString() });
  await assert.rejects(createDeviceEnrollmentProof(overlong, { directory, now: NOW }), /expired_or_out_of_window/);
  const malformed = challenge({ unexpected: true });
  await assert.rejects(createDeviceEnrollmentProof(malformed, { directory, now: NOW }), /challenge_invalid/);
  for (const nonce of [
    "A".repeat(42),
    "A".repeat(44),
    "A".repeat(42) + "B",
    "A".repeat(43) + "=",
    "A".repeat(42) + "+",
  ]) {
    await assert.rejects(
      createDeviceEnrollmentProof(challenge({ nonce }), { directory, now: NOW }),
      /challenge_invalid/,
    );
  }
});

test("enrollment proof cannot be created without current local contributor consent", async (t) => {
  const directory = await temporaryDirectory(t);
  await getDeviceIdentityStatus({ directory, createIfMissing: true });
  await revokeConsent();
  await assert.rejects(
    createDeviceEnrollmentProof(challenge(), { directory, now: NOW }),
    /compute_local_contributor_consent_required/,
  );
});

test("server verifier fails closed for malformed proof and challenge replay remains a server responsibility", async (t) => {
  const directory = await temporaryDirectory(t);
  await getDeviceIdentityStatus({ directory, createIfMissing: true });
  await acceptConsent();
  const serverChallenge = challenge();
  const proof = await createDeviceEnrollmentProof(serverChallenge, { directory, now: NOW });
  assert.equal(verifyDeviceEnrollmentProof({
    challenge: serverChallenge,
    proof: { ...proof, extra: "rejected" },
    now: NOW,
  }).reason, "compute_enrollment_proof_invalid");
  assert.equal(verifyDeviceEnrollmentProof({ challenge: serverChallenge, proof, now: NOW + 121000 }).verified, false);
});
