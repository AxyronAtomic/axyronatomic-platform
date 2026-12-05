import { createHash, createPublicKey, timingSafeEqual, verify } from "node:crypto";
import { getDeviceIdentityStatus, signDevicePayload } from "./device-identity.mjs";
import { loadPolicy } from "./local-policy.mjs";

const PROTOCOL = "axyron.compute.enrollment.v1";
const DOMAIN_AUDIENCE = "axyron-compute-enrollment-v1";
const CONSENT_POLICY_VERSION = "axyron-compute-contributor-v1";
const DOMAIN = "AXYRON-COMPUTE-DEVICE-IDENTITY-V1\n";
const MAX_CHALLENGE_LIFETIME_MS = 5 * 60 * 1000;
const CLOCK_SKEW_MS = 30 * 1000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isCanonicalNonce(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value)) return false;
  const decoded = Buffer.from(value, "base64url");
  return decoded.length === 32 && decoded.toString("base64url") === value;
}
const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  throw error;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return "{" + Object.keys(value).sort().map((key) =>
    JSON.stringify(key) + ":" + canonicalJson(value[key])).join(",") + "}";
}

function exactKeys(value, expected) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === expected.length
    && Object.keys(value).every((key) => expected.includes(key));
}

function canonicalTimestamp(value) {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) return false;
  try { return new Date(value).toISOString() === value; } catch { return false; }
}

function validateChallenge(challenge, now) {
  const keys = ["challengeId", "nonce", "issuedAt", "expiresAt", "audience"];
  if (!exactKeys(challenge, keys)
    || typeof challenge.challengeId !== "string" || !UUID_PATTERN.test(challenge.challengeId)
    || !isCanonicalNonce(challenge.nonce)
    || challenge.audience !== DOMAIN_AUDIENCE
    || !canonicalTimestamp(challenge.issuedAt) || !canonicalTimestamp(challenge.expiresAt)) {
    fail("compute_enrollment_challenge_invalid");
  }
  const issuedAt = Date.parse(challenge.issuedAt);
  const expiresAt = Date.parse(challenge.expiresAt);
  if (issuedAt > now + CLOCK_SKEW_MS || expiresAt <= now
    || expiresAt <= issuedAt || expiresAt - issuedAt > MAX_CHALLENGE_LIFETIME_MS) {
    fail("compute_enrollment_challenge_expired_or_out_of_window");
  }
  return Object.freeze({ ...challenge });
}

function enrollmentPayload(challenge, fingerprintSha256, consentPolicyVersion) {
  return {
    protocol: PROTOCOL,
    challengeId: challenge.challengeId,
    nonce: challenge.nonce,
    issuedAt: challenge.issuedAt,
    expiresAt: challenge.expiresAt,
    audience: challenge.audience,
    deviceFingerprintSha256: fingerprintSha256,
    consentAccepted: true,
    consentPolicyVersion,
  };
}

function fingerprintFor(publicKey) {
  return createHash("sha256")
    .update(publicKey.export({ type: "spki", format: "der" }))
    .digest();
}

export async function createDeviceEnrollmentProof(challenge, options = {}) {
  const now = options.now ?? Date.now();
  if (!Number.isSafeInteger(now)) fail("compute_enrollment_clock_invalid");
  const validated = validateChallenge(challenge, now);
  const policy = await loadPolicy();
  if (policy.consent?.accepted !== true || policy.consent?.policyVersion !== CONSENT_POLICY_VERSION) {
    fail("compute_local_contributor_consent_required");
  }
  const identity = await getDeviceIdentityStatus({ directory: options.directory });
  if (!identity.provisioned) fail("compute_device_identity_not_provisioned");
  const payload = enrollmentPayload(validated, identity.fingerprintSha256, policy.consent.policyVersion);
  const signed = await signDevicePayload(payload, { directory: options.directory });
  return Object.freeze({
    protocol: PROTOCOL,
    challengeId: validated.challengeId,
    publicKeyPem: identity.publicKeyPem,
    deviceFingerprintSha256: identity.fingerprintSha256,
    signatureBase64Url: signed.signatureBase64Url,
    consentAccepted: true,
    consentPolicyVersion: policy.consent.policyVersion,
  });
}

/**
 * Server-side cryptographic verification only. The caller MUST atomically
 * consume challengeId+nonce in persistent storage before accepting enrollment.
 */
export function verifyDeviceEnrollmentProof({ challenge, proof, now = Date.now() }) {
  if (!Number.isSafeInteger(now)) return { verified: false, reason: "compute_enrollment_clock_invalid" };
  try {
    const validated = validateChallenge(challenge, now);
    const keys = ["protocol", "challengeId", "publicKeyPem", "deviceFingerprintSha256", "signatureBase64Url", "consentAccepted", "consentPolicyVersion"];
    if (!exactKeys(proof, keys) || proof.protocol !== PROTOCOL
      || proof.challengeId !== validated.challengeId
      || typeof proof.publicKeyPem !== "string" || proof.publicKeyPem.length > 2048
      || typeof proof.deviceFingerprintSha256 !== "string" || !FINGERPRINT_PATTERN.test(proof.deviceFingerprintSha256)
      || typeof proof.signatureBase64Url !== "string" || !SIGNATURE_PATTERN.test(proof.signatureBase64Url)
      || proof.consentAccepted !== true || proof.consentPolicyVersion !== CONSENT_POLICY_VERSION) {
      fail("compute_enrollment_proof_invalid");
    }
    const publicKey = createPublicKey(proof.publicKeyPem);
    if (publicKey.asymmetricKeyType !== "ed25519") fail("compute_enrollment_public_key_invalid");
    const fingerprint = fingerprintFor(publicKey);
    const claimedFingerprint = Buffer.from(proof.deviceFingerprintSha256, "hex");
    if (claimedFingerprint.length !== fingerprint.length || !timingSafeEqual(fingerprint, claimedFingerprint)) {
      fail("compute_enrollment_fingerprint_mismatch");
    }
    const payload = enrollmentPayload(validated, proof.deviceFingerprintSha256, proof.consentPolicyVersion);
    const signature = Buffer.from(proof.signatureBase64Url, "base64url");
    if (signature.length !== 64 || signature.toString("base64url") !== proof.signatureBase64Url
      || !verify(null, Buffer.from(DOMAIN + canonicalJson(payload), "utf8"), publicKey, signature)) {
      fail("compute_enrollment_signature_invalid");
    }
    return Object.freeze({
      verified: true,
      protocol: PROTOCOL,
      challengeId: validated.challengeId,
      deviceFingerprintSha256: proof.deviceFingerprintSha256,
      publicKeyPem: proof.publicKeyPem,
    });
  } catch (error) {
    return Object.freeze({
      verified: false,
      reason: typeof error?.code === "string" ? error.code : "compute_enrollment_verification_failed",
    });
  }
}
