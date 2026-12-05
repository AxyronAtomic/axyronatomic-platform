#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

: "${AXYRON_APT_REPOSITORY_URL:?set the exact configured HTTPS repository URL}"
: "${AXYRON_APT_DISTRIBUTION:?set the exact configured distribution}"
: "${AXYRON_APT_COMPONENT:?set the exact configured component}"
: "${AXYRON_APT_ARCHITECTURE:?set the exact configured architecture}"

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "must_run_as_root" >&2
  exit 77
fi
for tool in mv stat cat; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'required_tool_missing:%s\n' "$tool" >&2; exit 69; }
done

[[ "$AXYRON_APT_REPOSITORY_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$ ]] || {
  echo "repository_url_must_be_a_plain_https_url_without_whitespace_or_query" >&2; exit 65;
}
for value in "$AXYRON_APT_DISTRIBUTION" "$AXYRON_APT_COMPONENT"; do
  [[ "$value" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid_distribution_or_component" >&2; exit 65; }
done
[[ "$AXYRON_APT_ARCHITECTURE" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "invalid_architecture" >&2; exit 65; }

source_file=/etc/apt/sources.list.d/axyron-atomic-compute.list
disabled_file=/etc/apt/sources.list.d/axyron-atomic-compute.list.disabled
keyring=/usr/share/keyrings/axyron-atomic-archive-keyring.gpg
[[ -f "$source_file" && ! -L "$source_file" ]] || {
  echo "managed_apt_source_missing_or_not_regular" >&2; exit 65;
}
[[ "$(stat -c '%u' "$source_file")" == "0" ]] || {
  echo "managed_apt_source_must_be_root_owned" >&2; exit 65;
}
[[ -f "$keyring" && ! -L "$keyring" ]] || {
  echo "managed_apt_keyring_missing_or_not_regular" >&2; exit 65;
}
[[ "$(stat -c '%u' "$keyring")" == "0" ]] || {
  echo "managed_apt_keyring_must_be_root_owned" >&2; exit 65;
}
[[ ! -e "$disabled_file" && ! -L "$disabled_file" ]] || {
  echo "disabled_source_target_already_exists" >&2; exit 73;
}

expected="$(printf 'deb [arch=%s signed-by=%s] %s %s %s' \
  "$AXYRON_APT_ARCHITECTURE" "$keyring" "$AXYRON_APT_REPOSITORY_URL" \
  "$AXYRON_APT_DISTRIBUTION" "$AXYRON_APT_COMPONENT")"
actual="$(cat "$source_file")"
[[ "$actual" == "$expected" ]] || {
  echo "managed_apt_source_does_not_match_expected_configuration" >&2; exit 67;
}

# Rename within the same directory: APT no longer loads the .list file.
# Keep the dedicated keyring and the package untouched for safe recovery.
mv -- "$source_file" "$disabled_file"
printf 'apt_source_disabled_and_preserved=%s\n' "$disabled_file"
printf 'keyring_preserved=%s\n' "$keyring"
printf '%s\n' "No apt update, package removal, service action, or node unenrollment was performed."
printf '%s\n' "To restore, rename the .disabled file to the original .list path after reviewing it."
