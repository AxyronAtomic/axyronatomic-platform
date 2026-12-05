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
for tool in gpg install mktemp stat cp mv rm awk chmod; do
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

key_listing="$(gpg --batch --with-colons --show-keys "$AXYRON_APT_KEY_FILE")"
primary_key_count="$(printf '%s\\n' "$key_listing" | awk -F: '$1 == "pub" { count++ } END { print count + 0 }')"
[[ "$primary_key_count" == "1" ]] || {
  echo "repository_key_file_must_contain_exactly_one_primary_key" >&2; exit 65;
}
key_fingerprint="$(printf '%s\\n' "$key_listing" |
  awk -F: '$1 == "pub" { want=1; next } want && $1 == "fpr" { print toupper($10); exit }')"
[[ "$key_fingerprint" == "$fingerprint" ]] || {
  echo "repository_key_fingerprint_mismatch" >&2; exit 67;
}

keyring_dir=/usr/share/keyrings
source_dir=/etc/apt/sources.list.d
keyring="$keyring_dir/axyron-atomic-archive-keyring.gpg"
source_file="$source_dir/axyron-atomic-compute.list"
for path in "$keyring" "$source_file"; do
  [[ ! -L "$path" ]] || { echo "refusing_symlink_target:$path" >&2; exit 65; }
  if [[ -e "$path" ]]; then
    [[ -f "$path" ]] || { echo "existing_target_must_be_regular_file:$path" >&2; exit 65; }
    [[ "$(stat -c '%u' "$path")" == "0" ]] || {
      echo "existing_target_must_be_root_owned:$path" >&2; exit 65;
    }
  fi
done
for dir in "$keyring_dir" "$source_dir"; do
  [[ -d "$dir" ]] || { echo "required_apt_directory_missing:$dir" >&2; exit 72; }
done

tmp_key="$(mktemp "$keyring_dir/.axyron-keyring.XXXXXX")"
tmp_source="$(mktemp "$source_dir/.axyron-source.XXXXXX")"
backup_key=""
backup_source=""
had_keyring=0
had_source=0
committed=0
transaction_started=0

rollback() {
  local failed=0
  (( transaction_started == 1 )) || return 0
  if (( committed == 0 )); then
    if (( had_keyring == 1 )); then
      if mv -f -- "$backup_key" "$keyring"; then backup_key=""; else failed=1; fi
    else
      rm -f -- "$keyring" || failed=1
    fi
    if (( had_source == 1 )); then
      if mv -f -- "$backup_source" "$source_file"; then backup_source=""; else failed=1; fi
    else
      rm -f -- "$source_file" || failed=1
    fi
  fi
  if (( failed != 0 )); then
    echo "apt_configuration_rollback_failed_manual_recovery_required" >&2
    return 1
  fi
}

cleanup() {
  local status=$?
  local preserve_backups=0
  if (( committed == 0 && transaction_started == 1 )); then
    if ! rollback; then
      status=1
      preserve_backups=1
    fi
  fi
  rm -f -- "${tmp_key:-}" "${tmp_source:-}"
  if (( preserve_backups == 0 )); then
    rm -f -- "${backup_key:-}" "${backup_source:-}"
  else
    echo "recovery_backups_preserved:key=${backup_key:-none}:source=${backup_source:-none}" >&2
  fi
  exit "$status"
}
trap cleanup EXIT

gpg --batch --yes --dearmor --output "$tmp_key" "$AXYRON_APT_KEY_FILE"
chmod 0644 "$tmp_key"
printf 'deb [arch=%s signed-by=%s] %s %s %s\n' \
  "$AXYRON_APT_ARCHITECTURE" "$keyring" "$AXYRON_APT_REPOSITORY_URL" \
  "$AXYRON_APT_DISTRIBUTION" "$AXYRON_APT_COMPONENT" > "$tmp_source"
chmod 0644 "$tmp_source"

if [[ -e "$keyring" ]]; then
  backup_key="$(mktemp "$keyring_dir/.axyron-keyring-backup.XXXXXX")"
  cp -p -- "$keyring" "$backup_key"
  had_keyring=1
fi
if [[ -e "$source_file" ]]; then
  backup_source="$(mktemp "$source_dir/.axyron-source-backup.XXXXXX")"
  cp -p -- "$source_file" "$backup_source"
  had_source=1
fi
transaction_started=1

# Both staged files are on the same filesystems as their destinations.
# If the second replacement fails, EXIT cleanup restores the original pair.
install -o root -g root -m 0644 "$tmp_key" "$keyring"
install -o root -g root -m 0644 "$tmp_source" "$source_file"
committed=1

printf 'apt_repository_trust_configured\n'
printf 'key_fingerprint=%s\n' "$fingerprint"
printf 'source=%s\n' "$source_file"
printf '%s\n' "No apt update, package install, service activation, or node enrollment was performed."
printf '%s\n' "Review the source and run apt-get update manually; keep APT Valid-Until checking enabled."
