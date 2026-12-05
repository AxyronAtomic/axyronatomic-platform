#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

PACKAGE=axyron-compute-node-agent
MODE=plan
TARGET_VERSION=""

usage() {
  cat <<'USAGE'
Usage:
  axyron-compute-package-version.sh --version VERSION [--plan]
  axyron-compute-package-version.sh --version VERSION --apply

The default is plan-only. --apply performs apt-get update, simulates the exact
version change, then asks apt to install only that version without removing
packages. Downgrades require the explicit --apply flag and use
--allow-downgrades. APT signature and Valid-Until verification remain enabled.
USAGE
}

while (($#)); do
  case "$1" in
    --version)
      (($# >= 2)) || { usage >&2; exit 64; }
      TARGET_VERSION=$2
      shift 2
      ;;
    --plan)
      MODE=plan
      shift
      ;;
    --apply)
      MODE=apply
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "unknown_argument:$1" >&2
      usage >&2
      exit 64
      ;;
  esac
done

[[ -n "$TARGET_VERSION" ]] || { usage >&2; exit 64; }
[[ "$TARGET_VERSION" =~ ^[0-9][A-Za-z0-9.+:~.-]*$ ]] || {
  echo "invalid_debian_package_version" >&2; exit 65;
}
[[ "$TARGET_VERSION" != *..* && "$TARGET_VERSION" != *//* ]] || {
  echo "invalid_debian_package_version" >&2; exit 65;
}
if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "must_run_as_root" >&2
  exit 77
fi
for tool in apt-get apt-cache dpkg-query dpkg; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'required_tool_missing:%s\n' "$tool" >&2; exit 69; }
done

current_version=""
if dpkg-query -W -f='${Status}\t${Version}\n' "$PACKAGE" 2>/dev/null |
  awk -F '\t' '$1 == "install ok installed" { print $2; found=1 } END { exit !found }' > /tmp/axyron-compute-installed-version.$$.txt; then
  current_version="$(cat "/tmp/axyron-compute-installed-version.$$.txt")"
fi
rm -f -- "/tmp/axyron-compute-installed-version.$$.txt"

if [[ -n "$current_version" ]]; then
  printf 'installed_version=%s\n' "$current_version"
else
  printf '%s\n' "installed_version=not-installed"
fi
printf 'requested_version=%s\n' "$TARGET_VERSION"

if [[ "$MODE" == "apply" ]]; then
  echo "Refreshing APT indexes using the configured signed repositories..."
  apt-get update
fi

simulation_args=(-s --no-install-recommends --no-remove install "$PACKAGE=$TARGET_VERSION")
downgrade=0
if [[ -n "$current_version" ]] && dpkg --compare-versions "$TARGET_VERSION" lt "$current_version"; then
  downgrade=1
  simulation_args+=(--allow-downgrades)
fi

echo "Simulating exact package version transaction..."
apt-get "${simulation_args[@]}"

if [[ "$MODE" == "plan" ]]; then
  printf '%s\n' "plan_only=true"
  printf '%s\n' "No package files or services were changed."
  printf '%s\n' "Review the simulation, then rerun with --apply to authorize the package transaction."
  exit 0
fi

install_args=(--yes --no-install-recommends --no-remove install "$PACKAGE=$TARGET_VERSION")
if (( downgrade == 1 )); then
  install_args+=(--allow-downgrades)
fi
echo "Applying the exact version transaction..."
apt-get "${install_args[@]}"
installed="$(dpkg-query -W -f='${Version}' "$PACKAGE")"
[[ "$installed" == "$TARGET_VERSION" ]] || {
  echo "post_install_version_mismatch:expected=$TARGET_VERSION:actual=$installed" >&2
  exit 70
}
printf 'installed_version_verified=%s\n' "$installed"
printf '%s\n' "No service was enabled or started and no node was enrolled."
