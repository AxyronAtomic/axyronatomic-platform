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

installed_record="$(dpkg-query -W -f='${Status}\t${Version}\n' "$PACKAGE" 2>/dev/null || true)"
current_version="$(printf '%s\n' "$installed_record" |
  awk -F '\t' '$1 == "install ok installed" { print $2; exit }')"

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

downgrade=0
if [[ -n "$current_version" ]] && dpkg --compare-versions "$TARGET_VERSION" lt "$current_version"; then
  downgrade=1
fi
simulation_args=(-s --no-install-recommends --no-remove)
if (( downgrade == 1 )); then
  simulation_args+=(--allow-downgrades)
fi
simulation_args+=(install "$PACKAGE=$TARGET_VERSION")

echo "Simulating exact package version transaction..."
simulation_output="$(apt-get "${simulation_args[@]}")" || {
  printf '%s\\n' "$simulation_output" >&2
  echo "apt_simulation_failed_no_changes_made" >&2
  exit 70
}
printf '%s\\n' "$simulation_output"

# A package update must not silently repair, upgrade, or remove unrelated
# packages. Parse APT's action records and fail closed on any other package.
unexpected_actions="$(printf '%s\\n' "$simulation_output" | awk -v target="$PACKAGE" '
  /^(Inst|Remv|Purg|Conf) / {
    action=$1
    package=$2
    sub(/:.*/, "", package)
    if (package != target) print action " " $2
  }
')"
if [[ -n "$unexpected_actions" ]]; then
  printf 'unexpected_package_actions:\\n%s\\n' "$unexpected_actions" >&2
  echo "refusing_transaction_that_changes_packages_other_than_$PACKAGE" >&2
  exit 71
fi

if [[ "$MODE" == "plan" ]]; then
  printf '%s\n' "plan_only=true"
  printf '%s\n' "No package files or services were changed."
  printf '%s\n' "Review the simulation, then rerun with --apply to authorize the package transaction."
  exit 0
fi

install_args=(--yes --no-install-recommends --no-remove)
if (( downgrade == 1 )); then
  install_args+=(--allow-downgrades)
fi
install_args+=(install "$PACKAGE=$TARGET_VERSION")
echo "Applying the exact version transaction..."
apt-get "${install_args[@]}"
installed="$(dpkg-query -W -f='${Version}' "$PACKAGE")"
[[ "$installed" == "$TARGET_VERSION" ]] || {
  echo "post_install_version_mismatch:expected=$TARGET_VERSION:actual=$installed" >&2
  exit 70
}
printf 'installed_version_verified=%s\n' "$installed"
printf '%s\n' "No service was enabled or started and no node was enrolled."
