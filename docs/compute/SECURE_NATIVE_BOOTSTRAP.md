# Compute Node Agent — trusted native bootstrap contract

**Status:** Linux launcher prototype exists; it is not built, installed, authenticated by a signed package, or operationally tested. Windows/macOS launchers and all workload execution remain blocked.

## Security objective

The Node.js coordinator must never execute a helper or inference runtime merely because a path exists or because a hash was checked earlier. The executable bytes authenticated must be the same file object handed to the kernel for execution. A manifest, public key, and fingerprint delivered together by an untrusted source do not establish trust.

## Trust chain and bootstrap root

The initial trust anchor cannot be bootstrapped by trusting the same unauthenticated installer that is asking the user to trust it. The first installation must therefore originate from one of these independently authenticated channels:

1. A signed OS-native package whose signing identity is verified by the platform package manager (preferred for managed distribution); or
2. A release bundle whose Ed25519 public-key fingerprint is published through an independently authenticated AXYRON channel and explicitly confirmed by the operator during first provisioning.

The package/release must bind the bootstrap launcher, helper, version, platform/architecture, and SHA-256 digests. The launcher itself must be authenticated by the OS package signature or the separately provisioned trust root. A checksum hosted beside an unsigned download is not an authentication mechanism.

The existing runtime trust-anchor CLI is a local key store, not a complete software installation root of trust. Its fingerprint confirmation is only meaningful when the expected fingerprint was obtained independently. Do not silently reuse a model/runtime key as a helper signing key: define separate signing identities and domain separation for agent bootstrap releases.

## Linux execution handoff

The Linux launcher design must:

1. Be installed by a trusted root-owned OS package or administrator-controlled installation process; the launcher itself, every directory component from `/`, and the helper must be root-owned and not group/world-writable. The launcher runs as an unprivileged user, without setuid or ambient root.
2. Accept only a fixed local configuration identifier; never accept a path, command, environment map, URL, or executable arguments from a remote job.
3. Open the helper relative to a trusted installation directory descriptor using openat2 with restrictive resolution (RESOLVE_BENEATH, RESOLVE_NO_SYMLINKS, and RESOLVE_NO_MAGICLINKS where supported), or a carefully reviewed openat/O_NOFOLLOW fallback that rejects unsupported conditions.
4. Verify the opened descriptor with fstat, root-owner/mode/type/size policy, and SHA-256/signature checks. Hash through that descriptor, not by reopening its pathname.
5. Execute that exact opened file object using a reviewed descriptor-based mechanism (fexecve or execveat with AT_EMPTY_PATH), preserving the verified descriptor identity. The current prototype copies the opened bytes into a memfd, verifies the digest, applies write/grow/shrink/exec seals, validates native ELF architecture and Linux ABI metadata/program-header bounds, and executes the sealed descriptor with execveat. If the platform/kernel/filesystem cannot provide the required semantics, fail closed; never fall back to execve(path) after verification.
6. Set a minimal fixed environment, close every unrelated inherited descriptor, set a controlled working directory and umask, and establish parent-death/process-group behavior before any workload can run.
7. Keep the helper's current behavior inert until the separately audited sandbox and supervisor are complete. No remote release command is allowed at this stage.

The current prototype additionally requires `MFD_EXEC` and `F_SEAL_EXEC`; unsupported kernels fail closed. It rejects rootless user namespaces unless both UID and GID namespace maps map namespace ID zero to host ID zero. It checks that the running launcher itself is a root-owned, non-group/world-writable regular executable and walks its parent path to verify every directory component is root-owned and not group/world-writable. This establishes a system-administrator/package-manager trust assumption, not an in-launcher package-signature verifier. The implementation must explicitly handle script/interpreter edge cases: the executable must be a native ELF binary, not a shebang script whose interpreter resolution can reintroduce pathname substitution. Verify the expected ELF class, machine architecture, and ABI before execution. Descriptor-based execution does not by itself establish sandboxing or protect a compromised kernel.

## Other operating systems

- **Windows:** require Authenticode verification against a pinned publisher identity plus explicit ACL/owner checks on the installation directory and executable. Use a native launcher and Job Objects/AppContainer (or an equivalent reviewed isolation boundary). Node POSIX mode bits are not Windows ACL verification.
- **macOS:** require Developer ID code-signature and designated-requirement verification, hardened runtime/notarization policy where applicable, and a supported sandbox mechanism. Do not use deprecated sandbox-exec as the security boundary.
- Do not advertise a platform as supported until its native verification and isolation path is implemented and tested on that platform.

## Required negative tests and operational evidence

Before the launcher can be considered production-ready, tests must cover: modified manifest, wrong signing key/fingerprint, revoked key, expired release, wrong architecture/ABI, symlink and magic-link traversal, path replacement during verification, file mutation during hashing, descriptor replacement attempts, untrusted inherited descriptors/environment, helper crash, parent death, malformed protocol, and unsupported kernel/filesystem behavior. The key acceptance property is that a file swapped at its original pathname after the verified descriptor is opened cannot cause different bytes to execute.

A controlled Linux integration run must capture the opened file identity, verified digest, executed image identity, process ancestry, inherited descriptor list, and fail-closed outcomes. Unit tests alone cannot establish kernel-level execution semantics.

## Explicit non-goals

This bootstrap does not implement the workload sandbox. Before any inference process can be released, a separate gate must enforce namespaces, no_new_privs, seccomp, read-only/minimal filesystem, network policy, cgroup resource ceilings, GPU-device allowlisting, thermal watchdog, process-tree termination, and a private release/abort channel. The existing start-gate helper remains abort-only and launchAllowed=false.

## Production gate

The Linux launcher source is now present, but no community/user node enrollment, remote job execution, model execution, or contributor reward may be enabled until a trusted root-owned packaging/install path, descriptor-bound execution, platform-specific sandbox, and operational evidence above pass review. Never weaken the gate to make installation appear successful.
