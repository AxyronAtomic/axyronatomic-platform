#!/usr/bin/env bash
set -Eeuo pipefail

PACKAGE=axyron-compute-node-agent
ROOT=/usr/lib/axyron-compute-node-agent
EXPECTED=(
  /usr/bin/axyron-compute-node-agent
  "$ROOT/axyron-compute-bootstrap"
  "$ROOT/axyron-compute-start-gate"
  "$ROOT/package.json"
  "$ROOT/src/cli.mjs"
)

if [[ \${EUID:-$(id -u)} -ne 0 ]]; then
  echo "must_run_as_root" >&2
  exit 77
fi
for tool in dpkg dpkg-query stat; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'required_tool_missing:%s\n' "$tool" >&2; exit 69; }
done

status="$(dpkg-query -W -f='\${Status}' "$PACKAGE" 2>/dev/null || true)"
[[ "$status" == "install ok installed" ]] || {
  printf 'package_not_fully_installed:%s\n' "$status" >&2
  exit 70
}
version="$(dpkg-query -W -f='\${Version}' "$PACKAGE")"
architecture="$(dpkg-query -W -f='\${Architecture}' "$PACKAGE")"
printf 'package=%s\nversion=%s\narchitecture=%s\n' "$PACKAGE" "$version" "$architecture"

# dpkg -V checks the package's recorded file digests where available.
md5_manifest="/var/lib/dpkg/info/${PACKAGE}.md5sums"
[[ -s "$md5_manifest" && -f "$md5_manifest" && ! -L "$md5_manifest" ]] || {
  echo "package_md5_manifest_missing_or_invalid" >&2
  exit 71
}
verification="$(dpkg -V "$PACKAGE")"
if [[ -n "$verification" ]]; then
  printf 'dpkg_verification_mismatch:\n%s\n' "$verification" >&2
  exit 71
fi

# Verify the complete installed file list, not just the launcher.
while IFS= read -r file; do
  [[ -n "$file" ]] || continue
  [[ -e "$file" || -L "$file" ]] || {
    printf 'package_file_missing:%s\n' "$file" >&2
    exit 72
  }
done < <(dpkg-query -L "$PACKAGE")

# The fixed installation tree must not be redirected through symlinks.
for directory in /usr /usr/bin /usr/lib "$ROOT" "$ROOT/src"; do
  [[ -d "$directory" && ! -L "$directory" ]] || {
    printf 'unsafe_or_missing_directory:%s\n' "$directory" >&2
    exit 73
  }
  owner="$(stat -c '%u' "$directory")"
  mode="$(stat -c '%a' "$directory")"
  [[ "$owner" == "0" ]] || { printf 'directory_not_root_owned:%s\n' "$directory" >&2; exit 73; }
  (( (8#$mode & 0022) == 0 )) || { printf 'directory_group_or_world_writable:%s\n' "$directory" >&2; exit 73; }
done

for file in "\${EXPECTED[@]}"; do
  [[ -f "$file" && ! -L "$file" ]] || {
    printf 'expected_file_missing_or_not_regular:%s\n' "$file" >&2
    exit 74
  }
  owner="$(stat -c '%u' "$file")"
  mode="$(stat -c '%a' "$file")"
  [[ "$owner" == "0" ]] || { printf 'file_not_root_owned:%s\n' "$file" >&2; exit 74; }
  (( (8#$mode & 0022) == 0 )) || { printf 'file_group_or_world_writable:%s\n' "$file" >&2; exit 74; }
done

for executable in /usr/bin/axyron-compute-node-agent "$ROOT/axyron-compute-bootstrap" "$ROOT/axyron-compute-start-gate"; do
  [[ -x "$executable" ]] || { printf 'expected_executable_not_executable:%s\n' "$executable" >&2; exit 75; }
done

printf '%s\n' "installed_package_integrity=verified"
printf '%s\n' "This verifies installed files and ownership metadata only; it does not prove runtime safety, repository freshness, or absence of compromise in the host."
