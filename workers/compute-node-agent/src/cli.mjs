#!/usr/bin/env node
import { collectHardwareProfile } from "./hardware-profile.mjs";
import { detectIsolationCapabilities, evaluateRuntimeAdmission } from "./runtime-readiness.mjs";
import { CONFIG_PATH, loadPolicy, acceptConsent, revokeConsent, updateLocalPolicy } from "./local-policy.mjs";
import { createCgroupResourceManager } from "./cgroup-resource-manager.mjs";
import { evaluateExecutionReadiness } from "./execution-readiness.mjs";
import { createLocalJobStateStore, inspectLocalJobState } from "./job-state-store.mjs";
import { readFile } from "node:fs/promises";
import { provisionRuntimeTrustAnchor, loadRuntimeTrustAnchor, rotateRuntimeTrustAnchor, revokeRuntimeTrustAnchor, RUNTIME_TRUST_PATH } from "./runtime-trust-store.mjs";
import { verifyConfiguredRuntimeBinary } from "./runtime-trust-verifier.mjs";
import { getDeviceIdentityStatus } from "./device-identity.mjs";
import { createDeviceEnrollmentProof } from "./enrollment-protocol.mjs";

function usage() {
  console.log([
    "AXYRON Compute Node Agent (local bootstrap)",
    "",
    "Commands:",
    "  profile                 Detect local CPU, memory, OS and supported GPU metadata",
    "  status                  Show local consent and policy state",
    "  runtime-check           Check local policy and sandbox readiness (never launches jobs)",
    "  cgroup-check            Inspect an explicitly delegated Linux cgroup v2 root (read-only)",
    "  job-state-check         Verify the local append-only job journal and rebuild the replay index",
    "  job-state-inspect       Inspect journal integrity without creating locks or changing local state",
    "  device-identity          Create or show the local Ed25519 device identity (POSIX only)",
    "  device-identity-status   Inspect local device identity without provisioning it",
    "  enrollment-proof --challenge-file <json>  Sign a valid, short-lived Controller challenge",
    "  trust-init --public-key-file <pem> --fingerprint <sha256> --confirm-fingerprint <sha256>",
    "                          Provision the local runtime registry key after out-of-band fingerprint verification",
    "  trust-status             Show whether a protected local runtime trust anchor is provisioned",
    "  trust-rotate --transition-file <json> --confirm-fingerprint <sha256>",
    "                          Apply an old-key-signed rotation to a new Ed25519 registry key",
    "  trust-revoke --transition-file <json>",
    "                          Apply an old-key-signed permanent local trust revocation",
    "  runtime-trust-check --manifest-file <json> --runtime-path <local-path>",
    "                          Verify signed runtime metadata and local binary bytes; never executes",
    "  consent --accept        Record explicit contributor consent",
    "  consent --revoke        Revoke consent and disable contribution locally",
    "  enable                  Enable local contribution after consent",
    "  disable                 Disable local contribution immediately",
    "  policy --gpu <0-100> --temperature <40-100> --bandwidth <0-10000>",
    "",
    "This release does not enroll with the Compute Controller or execute remote jobs.",
  ].join("\n"));
}

function parseIntegerFlag(args, flag, current, min, max) {
  const index = args.indexOf(flag);
  if (index === -1) return current;
  const value = Number(args[index + 1]);
  if (!Number.isInteger(value) || value < min || value > max) throw new Error(`invalid_value_for_${flag}`);
  return value;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "help" || command === "--help") return usage();

  if (command === "device-identity" || command === "device-identity-status") {
    const identity = await getDeviceIdentityStatus({ createIfMissing: command === "device-identity" });
    console.log(JSON.stringify(identity, null, 2));
    if (!identity.provisioned) process.exitCode = 1;
    return;
  }

  if (command === "enrollment-proof") {\n    if (args.length !== 2 || args[0] !== "--challenge-file" || !args[1] || args[1].startsWith("--")) {\n      throw new Error("use_enrollment_proof_challenge_file");\n    }\n    const challengeJson = await readFile(args[1], { encoding: "utf8" });\n    if (Buffer.byteLength(challengeJson, "utf8") > 8 * 1024) throw new Error("enrollment_challenge_too_large");\n    let challenge;\n    try { challenge = JSON.parse(challengeJson); } catch { throw new Error("enrollment_challenge_json_invalid"); }\n    const proof = await createDeviceEnrollmentProof(challenge);\n    console.log(JSON.stringify(proof, null, 2));\n    return;\n  }\n\n  if (command === "runtime-trust-check") {
    const valueFor = (flag) => {
      const index = args.indexOf(flag);
      if (index === -1 || !args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`missing_${flag.slice(2).replaceAll("-", "_")}`);
      return args[index + 1];
    };
    if (args.length !== 4 || args.filter((arg) => arg.startsWith("--")).length !== 2) throw new Error("invalid_runtime_trust_check_arguments");
    const manifestJson = await readFile(valueFor("--manifest-file"), { encoding: "utf8" });
    if (Buffer.byteLength(manifestJson, "utf8") > 8 * 1024) throw new Error("runtime_manifest_too_large");
    const result = await verifyConfiguredRuntimeBinary(manifestJson, { executablePath: valueFor("--runtime-path") });
    console.log(JSON.stringify(result, null, 2));
    if (!result.verified) process.exitCode = 1;
    return;
  }

  if (command === "trust-rotate" || command === "trust-revoke") {
    const required = command === "trust-rotate"
      ? ["--transition-file", "--confirm-fingerprint"]
      : ["--transition-file"];
    if (args.length !== required.length * 2) throw new Error("invalid_runtime_trust_transition_arguments");
    const valueFor = (flag) => {
      const index = args.indexOf(flag);
      if (index === -1 || !args[index + 1] || args[index + 1].startsWith("--")
        || args.indexOf(flag, index + 1) !== -1) throw new Error("invalid_" + flag.slice(2).replaceAll("-", "_"));
      return args[index + 1];
    };
    for (let i = 0; i < args.length; i += 2) {
      if (!required.includes(args[i])) throw new Error("unknown_runtime_trust_transition_option");
    }
    const transitionJson = await readFile(valueFor("--transition-file"), { encoding: "utf8" });
    if (Buffer.byteLength(transitionJson, "utf8") > 8 * 1024) throw new Error("runtime_trust_transition_too_large");
    const result = command === "trust-rotate"
      ? await rotateRuntimeTrustAnchor(transitionJson, { confirmationFingerprintSha256: valueFor("--confirm-fingerprint") })
      : await revokeRuntimeTrustAnchor(transitionJson);
    console.log(JSON.stringify({
      ...result,
      publicKeyPem: undefined,
      trustPath: RUNTIME_TRUST_PATH,
      note: "Transitions must be signed by the currently pinned private key. Local rollback by the same user or administrator/root compromise is not prevented.",
    }, null, 2));
    if (!result.trusted && result.applied !== true) process.exitCode = 1;
    return;
  }

  if (command === "trust-status") {
    const anchor = await loadRuntimeTrustAnchor();
    console.log(JSON.stringify({
      ...anchor,
      publicKeyPem: undefined,
      trustPath: RUNTIME_TRUST_PATH,
      note: "The fingerprint must have been verified through an independent trusted channel. This local file is not protected against an attacker with the same account or administrator/root access.",
    }, null, 2));
    if (!anchor.trusted) process.exitCode = 1;
    return;
  }

  if (command === "trust-init") {
    const valueFor = (flag) => {
      const index = args.indexOf(flag);
      if (index === -1 || !args[index + 1] || args[index + 1].startsWith("--")) {
        throw new Error(`missing_${flag.replace(/^--/, "").replaceAll("-", "_")}`);
      }
      if (args.indexOf(flag, index + 1) !== -1) throw new Error(`duplicate_${flag}`);
      return args[index + 1];
    };
    const allowed = new Set(["--public-key-file", "--fingerprint", "--confirm-fingerprint"]);
    for (const arg of args) {
      if (arg.startsWith("--") && !allowed.has(arg)) throw new Error("unknown_trust_init_option");
    }
    if (args.length !== 6) throw new Error("invalid_trust_init_arguments");
    const keyPath = valueFor("--public-key-file");
    const fingerprint = valueFor("--fingerprint");
    const confirmation = valueFor("--confirm-fingerprint");
    const publicKeyPem = await readFile(keyPath, { encoding: "utf8" });
    if (publicKeyPem.length > 4096) throw new Error("runtime_registry_public_key_too_large");
    const result = await provisionRuntimeTrustAnchor({
      publicKeyPem,
      expectedFingerprintSha256: fingerprint,
      confirmationFingerprintSha256: confirmation,
    });
    console.log(JSON.stringify({
      ...result,
      publicKeyPem: undefined,
      trustPath: RUNTIME_TRUST_PATH,
      note: "Only provision a fingerprint obtained and checked independently of the supplied PEM. Same-account or administrator/root compromise remains out of scope.",
    }, null, 2));
    if (!result.trusted) process.exitCode = 1;
    return;
  }

  if (command === "profile") {
    console.log(JSON.stringify(await collectHardwareProfile(), null, 2));
    return;
  }

  if (command === "job-state-inspect") {
    const result = await inspectLocalJobState();
    console.log(JSON.stringify(result, null, 2));
    if (result.present && result.status !== "verified") process.exitCode = 1;
    return;
  }

  if (command === "job-state-check") {
    const store = createLocalJobStateStore();
    try {
      const result = await store.open();
      console.log(JSON.stringify({ ...result, capabilities: store.capabilities }, null, 2));
    } finally {
      await store.close();
    }
    return;
  }

  if (command === "cgroup-check") {
    const result = await createCgroupResourceManager().preflight();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (command === "runtime-check") {
    const [policy, hardwareProfile, isolation, trustAnchor, cgroup] = await Promise.all([
      loadPolicy(),
      collectHardwareProfile(),
      detectIsolationCapabilities(),
      loadRuntimeTrustAnchor(),
      createCgroupResourceManager().preflight().catch((error) => ({
        preflightPassed: false,
        launchAllowed: false,
        reason: error instanceof Error ? error.message : "cgroup_preflight_failed",
      })),
    ]);
    const admission = evaluateRuntimeAdmission({ policy, hardwareProfile });
    const executionReadiness = evaluateExecutionReadiness({ admission, isolation, cgroup, trustAnchor });
    console.log(JSON.stringify({
      launchAllowed: false,
      admission,
      isolation,
      cgroup,
      trustAnchor: {
        trusted: trustAnchor.trusted === true,
        status: trustAnchor.status ?? "unavailable",
        fingerprintSha256: trustAnchor.fingerprintSha256 ?? null,
        generation: trustAnchor.generation ?? null,
        reason: trustAnchor.reason ?? null,
      },
      executionReadiness,
      note: "Diagnostic only. It does not create a process, execute a runtime, attach a cgroup, or accept a remote job.",
    }, null, 2));
    return;
  }

  if (command === "status") {
    const policy = await loadPolicy();
    console.log(JSON.stringify({
      configPath: CONFIG_PATH,
      consentAccepted: policy.consent.accepted,
      localOptInEnabled: policy.enabled && policy.consent.accepted,
      policy: {
        maxGpuPercent: policy.maxGpuPercent,
        maxTemperatureC: policy.maxTemperatureC,
        maxBandwidthMbps: policy.maxBandwidthMbps,
        allowWhileOnBattery: policy.allowWhileOnBattery,
        schedule: policy.schedule,
      },
      controllerConnection: "not_implemented",
      remoteJobExecution: "disabled",
    }, null, 2));
    return;
  }

  if (command === "consent") {
    if (args.length !== 1 || !["--accept", "--revoke"].includes(args[0])) throw new Error("use_consent_accept_or_revoke");
    const policy = args[0] === "--accept" ? await acceptConsent() : await revokeConsent();
    console.log(JSON.stringify({
      consentAccepted: policy.consent.accepted,
      localOptInEnabled: policy.enabled && policy.consent.accepted,
      configPath: CONFIG_PATH,
    }, null, 2));
    return;
  }

  if (command === "enable" || command === "disable") {
    const current = await loadPolicy();
    if (command === "enable" && !current.consent.accepted) throw new Error("explicit_consent_required_before_enable");
    const policy = await updateLocalPolicy({ enabled: command === "enable" });
    console.log(JSON.stringify({ localOptInEnabled: policy.enabled && policy.consent.accepted }, null, 2));
    return;
  }

  if (command === "policy") {
    const current = await loadPolicy();
    const policy = await updateLocalPolicy({
      maxGpuPercent: parseIntegerFlag(args, "--gpu", current.maxGpuPercent, 0, 100),
      maxTemperatureC: parseIntegerFlag(args, "--temperature", current.maxTemperatureC, 40, 100),
      maxBandwidthMbps: parseIntegerFlag(args, "--bandwidth", current.maxBandwidthMbps, 0, 10_000),
    });
    console.log(JSON.stringify({
      policy: {
        maxGpuPercent: policy.maxGpuPercent,
        maxTemperatureC: policy.maxTemperatureC,
        maxBandwidthMbps: policy.maxBandwidthMbps,
      },
      note: "Preferences are stored locally; enforcement is not active until runtime/scheduler integration is delivered.",
    }, null, 2));
    return;
  }

  usage();
  throw new Error("unknown_command");
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
  process.exitCode = 1;
});
