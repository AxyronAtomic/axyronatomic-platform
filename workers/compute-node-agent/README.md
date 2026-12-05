# AXYRON Compute Node Agent

Cross-platform local bootstrap for a future opt-in contributor node. This package is separate from workers/inference-agent, which remains the deployed GPU.ai worker.

## Requirements

- Node.js 20 or newer.
- Windows or Linux for the supplied per-user install scripts. macOS can run the CLI directly from the workspace.
- Optional GPU utilities: NVIDIA nvidia-smi, AMD ROCm rocm-smi on Linux, Windows PowerShell CIM, or macOS system_profiler.

## Per-user installation

Linux: run chmod +x install.sh, then ./install.sh. The default destination is ~/.local/lib/axyron-compute-node-agent; set AXYRON_COMPUTE_INSTALL_DIR to override it. Run the installed CLI with node ~/.local/lib/axyron-compute-node-agent/src/cli.mjs status.

Windows PowerShell: run .\install.ps1 without administrator elevation. The default destination is %LOCALAPPDATA%\Programs\Axyron\ComputeNodeAgent. Run the installed CLI with node "$env:LOCALAPPDATA\Programs\Axyron\ComputeNodeAgent\src\cli.mjs" status.

The scripts copy only the workspace manifest and source modules. They do not register services, modify PATH, schedule startup, download binaries or connect to a server. No GPU driver, runtime, model, administrator privilege or external dependency is installed.

## Development commands

From the monorepo root: npm run profile --workspace=@axyron/compute-node-agent; npm run start --workspace=@axyron/compute-node-agent -- status; npm run start --workspace=@axyron/compute-node-agent -- consent --accept; npm run start --workspace=@axyron/compute-node-agent -- enable; npm run start --workspace=@axyron/compute-node-agent -- disable; npm run start --workspace=@axyron/compute-node-agent -- consent --revoke.

The default policy is disabled. Explicit consent is required before local contribution can be enabled. Revoking consent disables the local opt-in. Configuration is stored under the user's config directory; set AXYRON_COMPUTE_CONFIG_DIR to override it.

## Runtime readiness and supervisor contract

Run \`node src/cli.mjs runtime-check\` to inspect local opt-in, schedule, GPU telemetry and isolation prerequisites. This is a diagnostic gate only: it never launches a process, model or job. The result always reports \`launchAllowed: false\` until an audited executor and enforceable resource controls exist.

The local supervisor contract validates a small declarative inference envelope: UUID job/nonce identifiers, short expiry, fixed runtime identifiers, SHA-256 model digest and bounded CPU/RAM/GPU/duration budgets. Unknown fields are rejected, including executable names, commands, filesystem paths, environment variables, URLs and arbitrary payloads. The contract is not a queue, replay database, model allowlist or runtime. A valid envelope is reported as \`validated_not_executable\`; it cannot be launched. The local job-state journal persists validated job IDs and nonces in an append-only SHA-256 hash chain, uses an exclusive process lock, rejects replay/duplicate IDs and fails closed on a stale lock or modified journal. It deliberately has no transition to running and cannot execute work. Run `node src/cli.mjs job-state-inspect` for a strictly read-only integrity inspection: it does not create the state directory, acquire a lock, or rebuild an index. Run `node src/cli.mjs job-state-check` only when you explicitly want the store opened under its exclusive lock and the in-memory replay index rebuilt. The hash chain detects modification but is not tamper-proof against a local administrator who can rewrite the entire journal. Journal appends are serialized within the process; duplicate job/nonce and transition checks happen before bytes are persisted, and shutdown waits for queued appends. If a write begins and then fails (including fsync or post-write state application), that store instance is poisoned and refuses further reads/writes until the journal is reopened and fully verified.

Linux readiness inspects the bubblewrap binary, visible user/mount/PID/network/IPC/UTS namespaces and cgroup v2 controller/limit files for the current process cgroup. It only reads host state. A writable cgroup directory is a diagnostic candidate, not proof of delegated controller ownership. The `cgroup-check` command is read-only. The resource manager can provision child cgroups with CPU, memory and PID ceilings only beneath an explicitly configured delegated root; it refuses the system cgroup root, symlinked paths, roots not owned by the agent user, child groups with a different owner, writable-by-group/world roots, and missing/unenabled controllers. Inspect/removal is restricted to groups created by that same manager instance; a restarted agent deliberately cannot claim or delete groups based only on a matching name. Each configured `cpu.max`, `memory.max` and `pids.max` value is read back from the kernel and compared with the requested value before provisioning is reported successful. Provisioned groups are initially empty. The manager itself never launches work or changes parent controller configuration. A separate Linux primitive, `src/linux-stopped-child-attach.mjs`, can attach a direct child that is already stopped to a group owned by the current manager instance. It checks `/proc` PID/starttime, parent PID, UID and stopped state before attachment, writes `cgroup.procs`, then verifies membership and that the same child remains stopped. It does not create the child, send `SIGCONT`, launch a runtime or authorize resumption (`resumeAllowed: false`). The caller must still provide a native start gate and a separately audited sandbox. This is an attachment primitive, not a process supervisor or complete sandbox. Windows requires a native Job Object/AppContainer helper that is not bundled. macOS is deliberately unsupported because \`sandbox-exec\` is deprecated.

## Signed model artifact verification

`src/artifact-verifier.mjs` adds a local verification primitive for a future Model Registry integration. It accepts a bounded JSON manifest signed with Ed25519, requires the raw JSON to match its canonical encoding (rejecting duplicate keys and alternate encodings), validates the exact schema, expiry, runtime identifier and explicit approved-license status, then opens the named artifact without following a final-component symlink and verifies its byte count and SHA-256 digest. The caller must also provide an independently provisioned SHA-256 fingerprint of the registry public key's DER-encoded SubjectPublicKeyInfo; the verifier compares it in constant time before trusting the signature. The Ed25519 message is domain-separated with the fixed `AXYRON-COMPUTE-MODEL-MANIFEST-V1` context to prevent cross-protocol signature reuse. Supplying a public key without this separate pin is rejected. The artifact is read through one file descriptor and metadata is compared before/after hashing to detect ordinary concurrent replacement or mutation. The verifier rejects path traversal and returns `artifact_verified_not_executable`; `launchAllowed` remains false.

This module is not connected to Controller or a model download path. The trusted Ed25519 public key and its fingerprint must be provisioned independently by a trusted installation/registry bootstrap (for example, signed installer configuration or a protected service deployment setting); accepting the key and fingerprint together from an untrusted job or manifest would defeat pinning. This module does not yet implement that bootstrap or key rotation. The manifest's license status is only as trustworthy as that pinned signing authority. A successful hash check does not make the file immutable after verification, authenticate a runtime binary, or prove sandbox isolation. Tests were added but deliberately not executed in this cut.

## Security boundary and limitations

- Hardware profiling uses fixed argument lists, timeouts and bounded output; it does not invoke a shell.
- Hostnames, serial numbers, MAC addresses and device identifiers are omitted from the profile.
- The agent does not accept remote commands, download code, install drivers, load models or execute inference jobs.
- GPU utilization and temperature are checked at admission when telemetry exists, but there is no live watchdog, GPU throttle or bandwidth enforcement. Missing GPU telemetry blocks admission. The diagnostic explicitly reports these gaps and never launches work.
- Policy reads reject oversized files and, where supported by the OS, avoid following symbolic links. Temporary writes use exclusive random filenames and atomic replacement. Unknown persisted policy fields are rejected.
- Windows ACLs are inherited from the profile directory and are not explicitly hardened by this release.
- No production process executor, audited namespace/seccomp profile, GPU throttle, bandwidth enforcement, Windows native sandbox helper or macOS isolation backend exists. The signed artifact verifier is not wired to Controller or a remote Model Registry. Linux now has a native inert start-gate helper and a stopped-child-to-cgroup attachment primitive, but no workload release path, signal/reap lifecycle supervisor for real jobs, runtime execution path or complete sandbox. Controller enrollment, device certificates, heartbeat, scheduler polling and job protocol depend on Carrera 3 and do not exist here.
- Windows adapter VRAM may be unavailable or capped by legacy WMI; it is informational only.
- GPU temperature/utilization are reported only when vendor utilities expose them. Missing telemetry is null, never fabricated.
- These scripts are unsigned and are not production installers or auto-update mechanisms.

This is a bootstrap milestone, not a production-ready distributed compute client.

## Local runtime binary verification

`src/runtime-binary-verifier.mjs` adds a diagnostic verifier for the locally installed `llama.cpp` or `vllm` executable. It accepts only a strict local policy containing an absolute canonical executable path and SHA-256 digest; job envelopes cannot supply either value. On POSIX hosts it rejects symlinks/non-canonical paths, non-regular files, non-executable files, group/world-writable binaries, unexpected owners when an expected UID is configured, oversized files and files that change while being hashed. The digest comparison is constant-time. The result is `runtime_binary_verified_not_executable`; it never starts the runtime.

The policy object is only trustworthy if a future signed installer or protected local bootstrap provisions it independently. This verifier does not establish that trust channel, pin the policy source, prevent replacement after verification, verify runtime dependencies/shared libraries, or close the time-of-check/time-of-use gap that a real executor must solve. Windows fails closed until a native Authenticode and ACL verifier exists. This primitive is not connected to the supervisor or Controller and does not enable inference. Tests were added but deliberately not executed in this cut.

## Signed runtime release verification

`src/runtime-trust-verifier.mjs` verifies a canonical, bounded Ed25519 runtime-release manifest with a separate signature domain (`AXYRON-COMPUTE-RUNTIME-MANIFEST-V1`). The manifest binds runtime family, release version, SHA-256, exact byte size and a short validity window. The verifier requires both the registry public key and its independently calculated DER/SPKI SHA-256 fingerprint; it checks the fingerprint in constant time before signature verification. `verifyTrustedRuntimeBinary` then checks the locally configured executable path and verifies the bytes against that signed release. The executable path is an explicit local configuration input and is never accepted from a manifest or job. Both APIs always return `launchAllowed: false`.

**Trust-anchor boundary:** passing a public key and its fingerprint together from the same untrusted source provides no protection. The caller must obtain the key/fingerprint pair through an independently authenticated installation or administrative provisioning channel. This module verifies the pair and signed release but does not implement that bootstrap, secure key storage, key rotation/revocation, or protect against a local administrator replacing the bootstrap configuration. Runtime dependencies/shared libraries are not covered. Windows remains blocked by the underlying POSIX-only binary verifier until native Authenticode and ACL verification is implemented. Tests were added but not executed.

## Local runtime trust-anchor provisioning

The agent now has an explicit first-use trust-anchor store in `src/runtime-trust-store.mjs`. On POSIX systems it stores the Ed25519 public key and its DER/SPKI SHA-256 fingerprint under the agent config directory, refuses overwrite, requires the operator to supply the fingerprint obtained independently from the registry/release authority and to confirm that same fingerprint, validates the key type and fingerprint, and checks directory/file ownership and restrictive permissions. The record is canonical, size-bounded and revalidated on every load. The CLI exposes:

- `node src/cli.mjs trust-init --public-key-file <trusted-registry-public-key.pem> --fingerprint <independently-verified-sha256> --confirm-fingerprint <same-sha256>`
- `node src/cli.mjs trust-status`
- `node src/cli.mjs runtime-trust-check --manifest-file <signed-runtime-manifest.json> --runtime-path <local-runtime-binary>`

The runtime diagnostic reads the locally stored anchor; it does not accept a key from a job or manifest. It checks signed metadata and the local executable bytes but always returns `launchAllowed: false`.

**Critical bootstrap condition:** the fingerprint must be obtained through an independent authenticated channel (for example, a release publication signed through a separately trusted channel) and compared by the operator before provisioning. Typing a fingerprint copied from the same untrusted PEM/download location does not establish trust. The local store protects against other unprivileged POSIX users when the OS ownership/permission checks hold; it does not protect against compromise of the same user account, root/administrator, or a compromised installer. Windows fails closed until native ACL verification is implemented. Signed local key rotation/revocation is documented below; a signed remote bootstrap protocol is not implemented. Tests were added but not executed.

## Signed runtime trust-key rotation and revocation

The local trust store now supports two explicit state transitions, both authorized by an Ed25519 signature from the *currently pinned* registry key:

- `trust-rotate --transition-file <canonical-json> --confirm-fingerprint <new-key-sha256>` replaces the active registry key.
- `trust-revoke --transition-file <canonical-json>` permanently marks the local trust anchor revoked. Runtime verification then fails closed.

A transition document has exactly these fields: `schemaVersion` (1), `action` (`rotate` or `revoke`), `fromFingerprintSha256`, `toPublicKeyPem`, `toFingerprintSha256`, `generation`, `issuedAt`, `expiresAt`, and `signature`. Rotation supplies the new Ed25519 public key and its DER/SPKI SHA-256 fingerprint. Revocation sets both target fields to JSON `null`. The Ed25519 signature covers the canonical JSON of every field except `signature`, prefixed by `AXYRON-COMPUTE-TRUST-TRANSITION-V1\n`. The transition must be canonical JSON, match the current fingerprint, advance generation by exactly one, and be valid for no more than seven days. Rotation additionally requires the operator to confirm the new fingerprint.

Writes use an exclusive local lock, a unique temporary file, fsync, atomic rename and directory fsync. The active generation and fingerprint are re-read while holding the lock so a stale concurrent transition cannot overwrite a newer state. A crashed process may leave the lock file behind; do not delete it blindly while another agent process may still be active. Inspect the process and lock ownership before manual recovery.

**Security boundary:** signatures prevent an unauthenticated remote party from rotating/revoking the pin, but they do not protect against compromise of the currently trusted private key. The generation is checked against the current file and stale transition replay is rejected; it is not backed by TPM/secure hardware and cannot prevent a same-user/root attacker from restoring an older copy of the file. Revocation is local to this installation, not a global registry revocation broadcast. Windows continues to fail closed pending native ACL support. Tests were added but not executed.

## End-to-end execution readiness diagnostic

The `runtime-check` command now aggregates five independent local evidence sources: contributor policy admission, platform isolation diagnostics, explicitly delegated cgroup v2 preflight, and the locally stored runtime trust-anchor state. The result is emitted as `executionReadiness` with named checks and blockers. It is intentionally fail-closed: even if every diagnostic check reports success, launch remains disabled while the Controller job-authentication integration, Model Registry allowlist, job-to-runtime binding, audited sandbox profile, process start gate/supervisor, GPU throttling, bandwidth enforcement and thermal watchdog are absent.

The cgroup preflight is read-only and requires `AXYRON_COMPUTE_CGROUP_ROOT` to identify an explicitly delegated cgroup v2 directory. The diagnostic does not create cgroups, attach processes, invoke bubblewrap, start a runtime or accept remote work. The new readiness unit tests were added but not executed.


## Native Linux inert start gate

A small C helper is provided at `native/linux-start-gate.c`, with a hardened build recipe in `Makefile`. Build it on the target Linux host with `make` from this workspace. The helper forks one child, sets `PR_SET_PDEATHSIG=SIGKILL` and compares `getppid()` with the parent's PID captured before `fork` (closing the parent-death setup race), stops it with `SIGSTOP`, waits for and verifies the stopped state, then emits a bounded JSON line containing the child PID and helper PID. The child contains no exec path: if an unexpected `SIGCONT` occurs, it exits immediately. The helper accepts no arguments and has no release command; EOF or any input causes it to kill and reap the child. It does not require root or setuid.

This creates a real kernel-stopped child that can be attached by the separate cgroup primitive using the helper PID as `expectedParentPid`. It is intentionally abort-only: it cannot start a workload, apply namespaces/seccomp, supervise a runtime, or authorize resumption. The source and build flags have not been compiled or exercised in this change. Do not treat the helper as a production sandbox or executor.

`src/native-start-gate-bridge.mjs` adds the Node.js coordination layer for an already-started native helper process. It accepts a ChildProcess handle (not a binary path or command), validates the helper's one-line PID/PPID record, provisions a resource-limited cgroup, attaches and verifies the stopped direct child, sends the helper's abort byte, waits for clean helper exit/reaping, confirms the cgroup is empty, and removes only that manager-owned empty group. On malformed readiness, timeout or failure it attempts abort and leaves populated/uncertain cgroups untouched. This is an attach-then-abort integration check, not a reusable job executor: the bridge never resumes the child and always reports `launchAllowed: false`. The trusted installer/bootstrap that starts the helper is not implemented, and this bridge has not been exercised on a delegated Linux host.

## Linux stopped-child cgroup attachment primitive

`src/linux-stopped-child-attach.mjs` provides a deliberately narrow primitive for a future native supervisor. The caller supplies a cgroup name created by the same live cgroup-manager instance and a PID that must already be a direct child of the agent, owned by the agent UID and stopped (`T`/`t`) before attachment. The function checks the process identity using both `/proc/<pid>/stat` (including starttime, to detect PID reuse) and `/proc/<pid>/status`, requires an empty cgroup, writes the PID to `cgroup.procs`, then verifies membership, unchanged process identity and that the child is still stopped.

The function never sends `SIGCONT`, never creates a process, never chooses an executable and never marks the child runnable. Its result always has `resumeAllowed: false`. A caller must not resume the child until a separate native start-gate implementation, runtime/model trust binding, namespace and seccomp sandbox, and enforceable resource/thermal controls have been completed and reviewed. This module alone is not a secure executor. Parser tests were added but not run in this change.
## Native child reap verification

After the Linux start-gate helper is aborted, the Node bridge now checks `/proc/<pid>/stat` against the child starttime captured during cgroup attachment. It accepts only proof that the original process is absent or that the PID has been reused by a different process. If the same process remains, `/proc` is unreadable, or identity is ambiguous, the bridge fails closed and does not report successful reaping. This is a post-abort identity check, not a sandbox or workload executor. Unit tests were added but not executed.
The bridge's post-abort identity check validates the captured `/proc` starttime as a decimal value before reading process state. The native helper reads its abort channel with `read(2)` and retries interrupted system calls (`EINTR`) correctly; EOF, any byte, and read errors all remain abort-only. These changes were inspected but not compiled or executed, and the unit tests remain unrun.

The root `Makefile` keeps mandatory stack-protector, fortified-source, PIE, no-common, and RELRO/NOW linker flags separate from caller-provided `CFLAGS`/`LDFLAGS`, so ordinary environment overrides do not silently discard the baseline hardening. This is a build-recipe change only; the helper was not compiled or executed.


## Linux descriptor-bound bootstrap prototype

The native source `native/linux-trusted-bootstrap.c` and explicit `make bootstrap` target add a Linux-only handoff prototype. The build embeds the SHA-256 digest of the just-built abort-only start-gate helper into the launcher. At runtime the launcher uses `openat2` with no-symlink resolution, checks directory/file metadata, copies the opened helper descriptor into a memfd while hashing it, verifies the embedded digest, seals the memfd against writes/growth/shrink, checks that it is a native ELF for the build architecture, Linux OSABI/ABI version, and bounded program-header table, removes inherited descriptors above standard streams, and calls `execveat(AT_EMPTY_PATH)` on that sealed descriptor. It never executes the original pathname after hashing. The launcher accepts no arguments and does not read a helper path or digest from the environment.

Build only on supported Linux x86-64 or AArch64 with Linux headers exposing openat2/memfd/close_range and OpenSSL development headers/libraries. The launcher is deliberately restricted to a system trust path: the launcher executable, every directory component from `/` to the install directory, and the helper must be owned by root and not group/world-writable. A per-user install is rejected because another process under the same UID could replace the launcher or helper.

```sh
make bootstrap AXYRON_COMPUTE_INSTALL_DIR="/usr/local/lib/axyron-compute-node-agent"
```

The compiled helper must be installed at the exact fixed directory compiled into the launcher, using a trusted root-owned installation/package process. The launcher rejects rootless user namespaces unless UID/GID zero map to host ID zero, checks its own executable identity and walks the launcher parent path and helper install path component-by-component, requiring root ownership and no group/world write permission; the helper must also be root-owned and non-writable by group/others. It requests executable memfd creation plus `F_SEAL_EXEC` in addition to write/grow/shrink seals. Kernels that do not support these operations fail closed. This target does not install either binary, verify a package signature, or establish an independently trusted signing identity. The embedded helper digest protects the helper image only if the launcher was obtained through an authenticated package/release channel. Until that channel, native build evidence, replacement-race tests, and the sandbox are complete, this is a security prototype and MUST NOT be treated as a production trust root or enabled for remote jobs. The existing Node installer scripts do not build or install this native launcher. Windows and macOS remain unsupported by this bootstrap.


## Debian package staging (Linux prototype)

The Makefile provides an explicit `package-deb` target for Debian-family x86-64/AArch64 build hosts with a C toolchain, OpenSSL development files, Node.js 20+, `pkg-config`, and `dpkg-deb`:

```sh
make package-deb
```

The target stages the CLI, native abort-only helper, and descriptor-bound bootstrap under `/usr/lib/axyron-compute-node-agent`, plus the CLI entrypoint at `/usr/bin/axyron-compute-node-agent`. `dpkg-deb --root-owner-group` records root ownership in the package archive. The package contains no service unit, does not enroll a node, does not enable consent, and does not connect to the Controller.

**This output is unsigned.** Building a `.deb` is not signing it. Do not distribute or install it as a trusted release. Production distribution still requires a signed APT repository (InRelease/Release metadata and package hashes authenticated by an independently managed repository key), protected signing-key operations, release provenance, and installation only through an authenticated package-manager trust configuration. A local `dpkg -i` of an unsigned file does not establish the required trust chain.

The target has not been executed or validated on Debian/Ubuntu. It is packaging scaffolding, not a production installer. The bootstrap still launches only the abort-only helper and is not connected to remote jobs.

The Debian target compiles a distinct `bin/axyron-compute-bootstrap-deb` with `/usr/lib/axyron-compute-node-agent` embedded. It does not reuse the developer bootstrap binary, preventing a previously built `/usr/local/lib/...` launcher from being silently staged into the Debian package. The target creates its output directory but remains unexecuted and unsigned.


## Signed APT repository snapshot (manual, not published)

A local repository snapshot can be prepared with `packaging/debian/publish-apt-repository.sh`. The operator must provide:

- `APT_DEB_FILE`: path to the locally built `.deb`
- `APT_REPO_OUTPUT`: new, non-existing output directory; its parent must exist
- `APT_DISTRIBUTION`, `APT_COMPONENT`, `APT_ARCHITECTURE`
- `GNUPGHOME`: existing directory holding the protected signing key
- `AXYRON_APT_SIGNING_FINGERPRINT`: full primary-key fingerprint, independently verified

Example invocation (values are placeholders and must be replaced by the operator):

```sh
APT_DEB_FILE=/path/to/axyron-compute-node-agent.deb \
APT_REPO_OUTPUT=/path/to/output/axyron-apt-snapshot \
APT_DISTRIBUTION=stable APT_COMPONENT=main APT_ARCHITECTURE=amd64 \
GNUPGHOME=/secure/offline/gnupg \
AXYRON_APT_SIGNING_FINGERPRINT=REPLACE_WITH_VERIFIED_FULL_FINGERPRINT \
bash packaging/debian/publish-apt-repository.sh
```

The script checks the package identity/architecture, checks that the configured primary secret-key fingerprint exists, creates `Packages`, `Release`, `Release.gpg` and `InRelease`, verifies both signatures locally, exports the public archive key, and creates SHA-256 inventory. It builds a new local snapshot and does not upload it, alter APT sources, install packages, or publish a repository.

The signing key must remain outside the repository and should be held offline or in a protected signing environment. The exported public key must be distributed and pinned to clients through an independent authenticated channel; do not bootstrap trust by downloading the key from the same unauthenticated repository. The script has not been executed or validated on a Debian host.


### APT metadata freshness and interruption handling

The local repository snapshot now adds a seven-day `Valid-Until` field and `Acquire-By-Hash: yes` to its signed Release metadata. This bounds acceptance of stale snapshots when clients enforce APT's validity checks and supports hash-addressed index retrieval. The publisher uses separate EXIT cleanup and signal traps so INT/TERM terminate the process and then remove the temporary staging directory. This does not itself enforce client-side freshness policy; APT clients must keep `Check-Valid-Until` enabled and use the authenticated archive key through `signed-by`.

The Debian package declares the OpenSSL 3 runtime library alternative (`libssl3 | libssl3t64`) required by the native bootstrap linked against libcrypto. The exact alternative available is resolved by APT for the target distribution.


## Authenticated APT client configuration (Debian-family, not executed)

After the repository operator has published a signed snapshot, configure a client only after obtaining the ASCII-armored archive public key through a channel independent of the repository URL and independently verifying its full primary-key fingerprint. The helper below checks that the supplied key's primary fingerprint matches the separately supplied value, converts it to a dedicated keyring, and writes a source entry using APT's per-repository `signed-by=` restriction:

```sh
sudo env \\
  AXYRON_APT_KEY_FILE=/secure/path/axyron-archive-keyring.asc \\
  AXYRON_APT_KEY_FINGERPRINT=FULL_INDEPENDENTLY_VERIFIED_FINGERPRINT \\
  AXYRON_APT_REPOSITORY_URL=https://packages.example.invalid/axyron \\
  AXYRON_APT_DISTRIBUTION=stable \\
  AXYRON_APT_COMPONENT=main \\
  AXYRON_APT_ARCHITECTURE=amd64 \\
  bash packaging/debian/configure-apt-client.sh
```

The example hostname is intentionally non-routable and must be replaced with the actual HTTPS repository URL. The script requires root, rejects a non-HTTPS URL, whitespace/query strings, symlink targets and malformed identifiers, verifies the primary fingerprint before writing, and does not fetch the key, run `apt update`, install/upgrade packages, enable a service or enroll a node. Review `/etc/apt/sources.list.d/axyron-atomic-compute.list` before manually running `apt-get update`. Keep APT's `Acquire::Check-Valid-Until` enabled so the signed seven-day Release expiry is enforced. No global APT trust, `apt-key`, wildcard package pin, or unattended upgrade policy is installed.

This is configuration code only: it has not been run on Debian/Ubuntu, tested against a real signed repository, or validated for package installation/upgrade/rollback. The repository signing key must remain separately protected; a fingerprint copied from the same untrusted download as the key is not independent verification. Windows/macOS installation is not addressed by this APT path.


### APT client update recovery boundary

The APT client configuration helper stages the keyring and source file on their destination filesystems, refuses symlink/non-regular targets and pre-existing targets not owned by root, and keeps copies of the previous regular files while replacing the pair. If either replacement fails, its EXIT handler attempts to restore both previous files (or remove newly created files). If restoration itself fails, it reports the backup paths and deliberately preserves those backups for manual recovery. This is a best-effort two-file rollback, not a filesystem-wide atomic transaction: a power loss between the two replacements can leave a mixed state, so inspect both files and the preserved backups before retrying. No package installation, APT index refresh, service activation or node enrollment is performed. The helper has not been executed or fault-injection tested on Debian/Ubuntu.


### Disable an APT source without uninstalling the agent

If the configured repository must be taken out of service, `packaging/debian/disable-apt-client.sh` provides a reversible source-only operation. Supply the exact repository URL, distribution, component and architecture used during configuration:

```sh
sudo env \\
  AXYRON_APT_REPOSITORY_URL=https://packages.example.invalid/axyron \\
  AXYRON_APT_DISTRIBUTION=stable \\
  AXYRON_APT_COMPONENT=main \\
  AXYRON_APT_ARCHITECTURE=amd64 \\
  bash packaging/debian/disable-apt-client.sh
```

It verifies that the managed source and dedicated keyring are regular root-owned files, checks that the source contents exactly match the supplied configuration, then renames only the source to `axyron-atomic-compute.list.disabled`. It deliberately preserves the keyring and installed package so a reviewed source can be restored by renaming it back. It does not run `apt update`, remove packages, stop services or unenroll a node. This is a reversible repository-disable action, not a package rollback or full host recovery procedure. It has not been run on Debian/Ubuntu.


### Explicit Debian package version update and rollback

The helper `packaging/debian/axyron-compute-package-version.sh` provides an operator-controlled, exact-version package transaction. It defaults to simulation only:

```sh
sudo bash packaging/debian/axyron-compute-package-version.sh --version 0.1.0 --plan
```

Review the complete APT simulation and ensure the requested version is present in the configured, authenticated repositories. To authorize the transaction explicitly:

```sh
sudo bash packaging/debian/axyron-compute-package-version.sh --version 0.1.0 --apply
```

For package rollback, use the exact previously installed Debian version with the same command. The helper detects a lower target version and adds APT's explicit `--allow-downgrades` flag, but only in `--apply` mode. It refreshes APT indexes, simulates the exact version change, then installs only that version with `--no-remove` and without recommended packages; it verifies the installed version afterward. APT's repository signature and Release expiry checks are not disabled. The script does not enable/start a service or enroll a node.

This is a package-file rollback only. It cannot reverse future database/state migrations, remote node enrollment, jobs already running, or external side effects; those require separately versioned migration and recovery procedures. It has not been executed or fault-injection tested on Debian/Ubuntu. Do not treat a successful dpkg downgrade as proof that application data or runtime state has been rolled back.


### Verify an installed Debian package

After installing the package from the authenticated APT repository, an administrator can run a read-only integrity check:

```sh
sudo bash packaging/debian/verify-installed-package.sh
```

The package build now embeds a `DEBIAN/md5sums` manifest for its installed files. The verifier requires dpkg to report the package fully installed, requires that manifest, runs `dpkg -V`, checks that all package-listed paths exist, and checks root ownership plus non-group/world-writable permissions on the fixed installation tree and critical executables. It does not start services, enroll the node, execute the bootstrap, or repair files. If verification fails, preserve the output and reinstall only after reviewing the exact authenticated package version with the version-transaction helper.

MD5 is used here only for local accidental/tamper-change detection against the package's installed dpkg metadata; it is not a cryptographic publisher-authentication mechanism. Publisher authenticity remains the responsibility of the independently trusted APT signing key and signed Release metadata. An attacker with root access can replace both files and local package metadata, so this check cannot prove integrity against a compromised root account.


### Inspect and recover an interrupted Debian package transaction

Before attempting repair after a power loss or interrupted package operation, run the read-only diagnostic:

```sh
sudo bash packaging/debian/inspect-package-recovery.sh
```

It reports the package's exact dpkg state, the system-wide `dpkg --audit` findings, and an APT `-s -f install` dependency-repair simulation. It never runs `dpkg --configure -a`, `apt-get --fix-broken`, reinstall, downgrade, removal, service activation or node enrollment. A non-zero exit means at least one diagnostic command failed; preserve its output rather than interpreting it as a clean state.

If dpkg reports an unpacked or half-configured package, inspect the maintainer-script state and the full APT simulation before authorizing a separate repair. Do not run a broad repair command blindly: it can configure or alter packages beyond this agent. This diagnostic does not automatically restore files or roll back data, and it has not been executed or fault-injection tested on Debian/Ubuntu.


The exact-version helper also fails closed if dpkg reports an incomplete package state. Before applying an update, it inspects APT's simulated action records and refuses the transaction if any install/configure/remove/purge action targets a package other than `axyron-compute-node-agent`. This avoids using an agent update as an implicit system-wide dependency repair. This parser and the APT behavior must still be validated against supported Debian/Ubuntu releases; no shell or package tests have been run.


### Contributor policy durability and filesystem checks

On POSIX systems, policy reads now reject files with multiple hard links and require the current user to own the file with restrictive permissions. Writes validate the configuration directory and any existing destination before replacement, keep the temporary file exclusive, fsync the file, atomically rename it, then fsync the containing directory so the rename is durably recorded across a crash where the filesystem supports it. A failure after rename but before directory fsync is reported as uncertain; reopen and inspect the policy rather than assuming the previous or new version is durable. Windows currently receives only basic directory/type checks: Node.js does not verify the effective DACL, so Windows policy ACL assurance remains a production blocker until a native verifier is added.

### Local job journal filesystem hardening

The local journal now requires a canonical, non-symlink state directory owned by the current user with restrictive POSIX permissions. It rejects hard-linked lock and journal files, validates the journal inode across the pre-open and opened-descriptor checks, and fsyncs the state directory after creating/removing the lock so directory-entry changes are durably recorded where supported. Windows still lacks native DACL verification in this Node.js implementation; do not interpret the POSIX checks as equivalent Windows protection. These changes have only been inspected statically and have not been exercised on supported filesystems. Regression cases now cover read-only inspection of a missing directory (without creating it) and a valid journal (without acquiring a lock); they have not been executed.

The read-only inspection reports a missing journal separately from a verified journal and fails closed on truncation, hash-chain errors, replayed event IDs/job IDs/nonces, invalid transitions, unsafe ownership/permissions, hard links or concurrent file changes. It does not restore or rewrite data. Do not restore an old runtime trust-anchor backup: that could reinstate a revoked signing key or roll back its generation. Trust recovery must use a valid transition signed by the currently trusted key, or a separately authenticated administrator recovery procedure that explicitly re-establishes trust.


## Local device identity (POSIX prototype)

On Linux/POSIX, `node src/cli.mjs device-identity` creates an Ed25519 device key once, or displays the existing public identity. `node src/cli.mjs device-identity-status` inspects without provisioning. The private PKCS#8 key is stored in `device-identity.json` under the configured agent directory with owner-only directory/file permissions, exclusive creation, no-follow file opening, inode checks, bounded canonical JSON and public/private key consistency verification. The CLI never prints the private key. The module also exposes `signDevicePayload()`, which signs bounded canonical JSON with a domain-separated Ed25519 signature for a future enrollment challenge.

This is a local identity primitive, **not remote enrollment or hardware attestation**. The private key is not encrypted at rest; the protection boundary is the current OS account's filesystem permissions. The same account, administrator/root, malware running as that account, or a compromised host can access or replace it. Windows deliberately fails closed until native DPAPI/CNG and ACL handling exists. No Controller endpoint, one-time server challenge, device ownership binding, certificate issuance, heartbeat signature verification, rotation, or server-side revocation is connected yet. Do not send private key material to the Controller or treat the fingerprint as proof of trustworthy hardware.


## Signed device enrollment proof (protocol primitive)

The agent can now create a proof for a short-lived Controller challenge:

```sh
axyron-compute-node-agent enrollment-proof --challenge-file ./controller-challenge.json
```

The challenge schema is exact: `challengeId` (UUID), `nonce` (43–128 base64url characters), canonical ISO-8601 `issuedAt` and `expiresAt`, and audience `axyron-compute-enrollment-v1`. Its lifetime cannot exceed five minutes. The proof binds the challenge ID, nonce, timestamps, audience and device-key fingerprint to an Ed25519 signature. The public key and fingerprint are returned; private key material is never included.

The exported `verifyDeviceEnrollmentProof` helper performs cryptographic verification and fails closed on malformed challenges, expired challenges, key-type mismatch, fingerprint mismatch, signature mismatch and unexpected fields. It is a protocol primitive, not a Controller endpoint. **The server must atomically consume the challenge ID and nonce in persistent storage before accepting enrollment**; signature verification alone does not prevent replay. The Controller must also authenticate the account, verify explicit contributor consent, apply rate limits, bind the key to the owner/node record, and enforce revocation. No enrollment HTTP request, heartbeat or remote job transport is enabled by this change.
