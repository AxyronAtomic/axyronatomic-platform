#!/usr/bin/env node
import { collectHardwareProfile } from "./hardware-profile.mjs";
import { detectIsolationCapabilities, evaluateRuntimeAdmission } from "./runtime-readiness.mjs";
import { CONFIG_PATH, loadPolicy, acceptConsent, revokeConsent, updateLocalPolicy } from "./local-policy.mjs";
import { createCgroupResourceManager } from "./cgroup-resource-manager.mjs";
import { createLocalJobStateStore } from "./job-state-store.mjs";

function usage() {
  console.log([
    "AXYRON Compute Node Agent (local bootstrap)",
    "",
    "Commands:",
    "  profile                 Detect local CPU, memory, OS and supported GPU metadata",
    "  status                  Show local consent and policy state",
    "  runtime-check           Check local policy and sandbox readiness (never launches jobs)",
    "  cgroup-check            Inspect an explicitly delegated Linux cgroup v2 root (read-only)",
    "  job-state-check         Verify the local append-only job journal and replay index",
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

  if (command === "profile") {
    console.log(JSON.stringify(await collectHardwareProfile(), null, 2));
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
    const [policy, hardwareProfile, isolation] = await Promise.all([
      loadPolicy(),
      collectHardwareProfile(),
      detectIsolationCapabilities(),
    ]);
    const admission = evaluateRuntimeAdmission({ policy, hardwareProfile });
    console.log(JSON.stringify({
      launchAllowed: false,
      admission,
      isolation,
      note: "This command is diagnostic only. No process, model or remote job is launched.",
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
