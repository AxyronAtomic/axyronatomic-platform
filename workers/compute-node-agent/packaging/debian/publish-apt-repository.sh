#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

required=(APT_DEB_FILE APT_REPO_OUTPUT APT_DISTRIBUTION APT_COMPONENT APT_ARCHITECTURE GNUPGHOME AXYRON_APT_SIGNING_FINGERPRINT)
for name in "${required[@]}"; do
  if [[ -z "${!name:-}" ]]; then
    printf 'missing_required_environment:%s\n' "$name" >&2
    exit 64
  fi
done

for tool in dpkg-deb dpkg-scanpackages apt-ftparchive gpg sha256sum; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf 'required_tool_missing:%s\n' "$tool" >&2
    exit 69
  }
done

[[ -f "$APT_DEB_FILE" && ! -L "$APT_DEB_FILE" ]] || {
  echo "package_must_be_a_regular_non_symlink_file" >&2
  exit 65
}
[[ -d "$GNUPGHOME" && ! -L "$GNUPGHOME" ]] || {
  echo "gnupghome_must_be_an_existing_non_symlink_directory" >&2
  exit 65
}
[[ -d "$(dirname "$APT_REPO_OUTPUT")" ]] || {
  echo "repository_output_parent_must_exist" >&2
  exit 65
}
[[ ! -e "$APT_REPO_OUTPUT" && ! -L "$APT_REPO_OUTPUT" ]] || {
  echo "repository_output_must_not_exist" >&2
  exit 65
}
[[ "$APT_DISTRIBUTION" =~ ^[A-Za-z0-9._-]+$ ]] || {
  echo "invalid_distribution_name" >&2
  exit 65
}
[[ "$APT_COMPONENT" =~ ^[A-Za-z0-9._-]+$ ]] || {
  echo "invalid_component_name" >&2
  exit 65
}
[[ "$APT_ARCHITECTURE" =~ ^[A-Za-z0-9_-]+$ ]] || {
  echo "invalid_architecture_name" >&2
  exit 65
}
fingerprint="${AXYRON_APT_SIGNING_FINGERPRINT//[[:space:]]/}"
fingerprint="${fingerprint^^}"
[[ "$fingerprint" =~ ^([A-F0-9]{40}|[A-F0-9]{64})$ ]] || {
  echo "invalid_openpgp_fingerprint" >&2
  exit 65
}

package_name="$(dpkg-deb -f "$APT_DEB_FILE" Package)"
package_version="$(dpkg-deb -f "$APT_DEB_FILE" Version)"
package_arch="$(dpkg-deb -f "$APT_DEB_FILE" Architecture)"
[[ "$package_name" == "axyron-compute-node-agent" ]] || {
  echo "unexpected_package_name" >&2
  exit 65
}
[[ "$package_arch" == "$APT_ARCHITECTURE" || "$package_arch" == "all" ]] || {
  echo "package_architecture_mismatch" >&2
  exit 65
}
[[ "$package_version" =~ ^[A-Za-z0-9.+:~_-]+$ ]] || {
  echo "invalid_package_version" >&2
  exit 65
}

secret_fingerprint="$(gpg --batch --homedir "$GNUPGHOME" --with-colons --list-secret-keys "$fingerprint" \
  | awk -F: '$1 == "fpr" { print toupper($10); exit }')"
[[ "$secret_fingerprint" == "$fingerprint" ]] || {
  echo "configured_signing_key_fingerprint_not_found_as_primary_secret_key" >&2
  exit 67
}

parent="$(dirname "$APT_REPO_OUTPUT")"
stage="$(mktemp -d "$parent/.axyron-apt-repository.XXXXXX")"
cleanup() { rm -rf -- "$stage"; }
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

pool_path="pool/$APT_COMPONENT/a/axyron-compute-node-agent"
binary_path="dists/$APT_DISTRIBUTION/$APT_COMPONENT/binary-$APT_ARCHITECTURE"
mkdir -p "$stage/$pool_path" "$stage/$binary_path"
package_filename="$(basename "$APT_DEB_FILE")"
install -m 0644 "$APT_DEB_FILE" "$stage/$pool_path/$package_filename"

(
  cd "$stage"
  dpkg-scanpackages --arch "$APT_ARCHITECTURE" pool /dev/null > "$binary_path/Packages"
  gzip -n -9 -c "$binary_path/Packages" > "$binary_path/Packages.gz"
  valid_until="$(date -Ru -d '+7 days')"
  apt-ftparchive \
    -o "APT::FTPArchive::Release::Origin=AXYRON ATOMIC" \
    -o "APT::FTPArchive::Release::Label=AXYRON ATOMIC" \
    -o "APT::FTPArchive::Release::Suite=$APT_DISTRIBUTION" \
    -o "APT::FTPArchive::Release::Codename=$APT_DISTRIBUTION" \
    -o "APT::FTPArchive::Release::Components=$APT_COMPONENT" \
    -o "APT::FTPArchive::Release::Architectures=$APT_ARCHITECTURE" \
    release "dists/$APT_DISTRIBUTION" > "dists/$APT_DISTRIBUTION/Release"
  awk -v valid_until="$valid_until" '
    /^(MD5Sum|SHA1|SHA256|SHA512):$/ && !inserted {
      print "Valid-Until: " valid_until
      print "Acquire-By-Hash: yes"
      inserted = 1
    }
    { print }
    END { if (!inserted) exit 1 }
  ' "dists/$APT_DISTRIBUTION/Release" > "dists/$APT_DISTRIBUTION/Release.tmp"
  mv -- "dists/$APT_DISTRIBUTION/Release.tmp" "dists/$APT_DISTRIBUTION/Release"
)

gpg --batch --yes --homedir "$GNUPGHOME" --local-user "$fingerprint" \
  --armor --detach-sign --output "$stage/dists/$APT_DISTRIBUTION/Release.gpg" \
  "$stage/dists/$APT_DISTRIBUTION/Release"
gpg --batch --yes --homedir "$GNUPGHOME" --local-user "$fingerprint" \
  --clearsign --output "$stage/dists/$APT_DISTRIBUTION/InRelease" \
  "$stage/dists/$APT_DISTRIBUTION/Release"

gpg --batch --homedir "$GNUPGHOME" --verify \
  "$stage/dists/$APT_DISTRIBUTION/Release.gpg" \
  "$stage/dists/$APT_DISTRIBUTION/Release"
gpg --batch --homedir "$GNUPGHOME" --verify \
  "$stage/dists/$APT_DISTRIBUTION/InRelease"

gpg --batch --homedir "$GNUPGHOME" --armor --export "$fingerprint" \
  > "$stage/axyron-archive-keyring.asc"
[[ -s "$stage/axyron-archive-keyring.asc" ]] || {
  echo "public_archive_key_export_failed" >&2
  exit 68
}

(
  cd "$stage"
  find pool dists -type f -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS
)
mv -- "$stage" "$APT_REPO_OUTPUT"
trap - EXIT INT TERM

printf 'signed_repository_snapshot_created\n'
printf 'package=%s\n' "$package_name"
printf 'version=%s\n' "$package_version"
printf 'architecture=%s\n' "$package_arch"
printf 'distribution=%s\n' "$APT_DISTRIBUTION"
printf 'signing_fingerprint=%s\n' "$fingerprint"
printf 'output=%s\n' "$APT_REPO_OUTPUT"
printf '%s\n' "This creates a local signed snapshot only. It does not upload or publish it."
