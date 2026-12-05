#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

# Install repository trust only after the operator has verified the full
# primary-key fingerprint through a channel independent of APT_KEY_FILE.
: "${AXYRON_APT_KEY_FILE:?set AXYRON_APT_KEY_FILE to the independently obtained ASCII-armored public key}"
: "${AXYRON_APT_KEY_FINGERPRINT:?set AXYRON_APT_KEY_FINGERPRINT to its independently verified full fingerprint}"
: "${AXYRON_APT_REPOSITORY_URL:?set AXYRON_APT_REPOSITORY_URL to the HTTPS repository base URL}"
: "${AXYRON_APT_DISTRIBUTION:?set AXYRON_APT_DISTRIBUTION to the repository distribution}"
: "${AXYRON_APT_COMPONENT:?set AXYRON_APT_COMPONENT to the repository component}"
: "${AXYRON_APT_ARCHITECTURE:?set AXYRON_APT_ARCHITECTURE to the repository architecture}"

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "must_run_as_root" >&2
  exit 77
fi
for tool in gpg install mktemp; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'required_tool_missing:%s\n' "$tool" >&2; exit 69; }
done

[[ -f "$AXYRON_APT_KEY_FILE" && ! -L "$AXYRON_APT_KEY_FILE" && -r "$AXYRON_APT_KEY_FILE" ]] || {
  echo "repository_key_must_be_readable_regular_non_symlink_file" >&2; exit 65;
}
fingerprint="${AXYRON_APT_KEY_FINGERPRINT//[[:space:]]/}"
fingerprint="${fingerprint^^}"
[[ "$fingerprint" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || { echo "invalid_full_primary_fingerprint" >&2; exit 65; }
[[ "$AXYRON_APT_REPOSITORY_URL" =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?(/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$ ]] || {
  echo "repository_url_must_be_a_plain_https_url_without_whitespace_or_query" >&2; exit 65;
}
for value in "$AXYRON_APT_DISTRIBUTION" "$AXYRON_APT_COMPONENT"; do
  [[ "$value" =~ ^[A-Za-z0-9._-]+$ ]] || { echo "invalid_distribution_or_component" >&2; exit 65; }
done
[[ "$AXYRON_APT_ARCHITECTURE" =~ ^[A-Za-z0-9_-]+$ ]] || { echo "invalid_architecture" >&2; exit 65; }

key_fingerprint="$(gpg --batch --with-colons --show-keys "$AXYRON_APT_KEY_FILE" |
  awk -F: '$1 == "pub" { want=1; next } want && $1 == "fpr" { print toupper($10); exit }')"
[[ "$key_fingerprint" == "$fingerprint" ]] || {
  echo "repository_key_fingerprint_mismatch" >&2; exit 67;
}

keyring_dir=/usr/share/keyrings
source_dir=/etc/apt/sources.list.d
preferences_dir=/etc/apt/preferences.d
keyring="$keyring_dir/axyron-atomic-archive-keyring.gpg"
source_file="$source_dir/axyron-atomic-compute.list"
preferences_file="$preferences_dir/axyron-atomic-compute"
for path in "$keyring" "$source_file" "$preferences_file"; do
  [[ ! -L "$path" ]] || { echo "refusing_symlink_target:$path" >&2; exit 65; }
done
for dir in "$keyring_dir" "$source_dir" "$preferences_dir"; do
  [[ -d "$dir" ]] || { echo "required_apt_directory_missing:$dir" >&2; exit 72; }
done

tmp_key="$(mktemp "$keyring_dir/.axyron-keyring.XXXXXX")"
tmp_source="$(mktemp "$source_dir/.axyron-source.XXXXXX")"
tmp_preferences="$(mktemp "$preferences_dir/.axyron-preferences.XXXXXX")"
cleanup() { rm -f -- "$tmp_key" "$tmp_source" "$tmp_preferences"; }
trap cleanup EXIT
gpg --batch --yes --dearmor --output "$tmp_key" "$AXYRON_APT_KEY_FILE"
chmod 0644 "$tmp_key"
printf 'deb [arch=%s signed-by=%s] %s %s %s\n' \
  "$AXYRON_APT_ARCHITECTURE" "$keyring" "$AXYRON_APT_REPOSITORY_URL" \
  "$AXYRON_APT_DISTRIBUTION" "$AXYRON_APT_COMPONENT" > "$tmp_source"
chmod 0644 "$tmp_source"
cat > "$tmp_preferences" <<'PREF'
Package: axyron-compute-node-agent
Pin: origin *
Pin-Priority: 100
PREF
# A low priority prevents an accidental repository downgrade/upgrade from
# taking precedence over normal distribution packages. Explicit install by
# version remains an operator action.
chmod 0644 "$tmp_preferences"

install -o root -g root -m 0644 "$tmp_key" "$keyring"
install -o root -g root -m 0644 "$tmp_source" "$source_file"
install -o root -g root -m 0644 "$tmp_preferences" "$preferences_file"
trap - EXIT
rm -f -- "$tmp_key" "$tmp_source" "$tmp_preferences"

printf 'apt_repository_trust_configured\n'
printf 'key_fingerprint=%s\n' "$fingerprint"
printf 'source=%s\n' "$source_file"
printf '%s\n' "No apt update, package install, service activation, or node enrollment was performed."
printf '%s\n' "Review the source and run apt-get update manually; keep APT Valid-Until checking enabled."
