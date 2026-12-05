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
The default is plan-only. --apply refreshes authenticated APT indexes, simulates
the exact version change, then installs only that version. The simulation is
rejected if it would change any package other than this agent. Downgrades
require --apply and use --allow-downgrades. APT signature and Valid-Until
verification remain enabled.
USAGE
}
while (($#)); do
  case "$1" in
    --version) (($# >= 2)) || { usage >&2; exit 64; }; TARGET_VERSION=$2; shift 2 ;;
    --plan) MODE=plan; shift ;;
    --apply) MODE=apply; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown_argument:$1" >&2; usage >&2; exit 64 ;;
  esac
done
[[ -n "$TARGET_VERSION" ]] || { usage >&2; exit 64; }
[[ "$TARGET_VERSION" =~ ^[0-9][A-Za-z0-9.+:~.-]*$ ]] || { echo "invalid_debian_package_version" >&2; exit 65; }
[[ "$TARGET_VERSION" != *..* && "$TARGET_VERSION" != *//* ]] || { echo "invalid_debian_package_version" >&2; exit 65; }
if [[ \${EUID:-$(id -u)} -ne 0 ]]; then echo "must_run_as_root" >&2; exit 77; fi
for tool in apt-get dpkg-query dpkg awk; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'required_tool_missing:%s\n' "$tool" >&2; exit 69; }
done
installed_record="$(dpkg-query -W -f='\${Status}\t\${Version}\n' "$PACKAGE" 2>/dev/null || true)"
current_status="$(printf '%s\n' "$installed_record" | awk -F '\t' 'NF >= 2 { print $1; exit }')"
current_version="$(printf '%s\n' "$installed_record" | awk -F '\t' 'NF >= 2 { print $2; exit }')"
if [[ -n "$installed_record" && "$current_status" != "install ok installed" ]]; then
  printf 'package_state_not_recoverable_by_version_transaction:%s\n' "$current_status" >&2
  printf '%s\n' "Run inspect-package-recovery.sh and review dpkg state before any repair." >&2
  exit 70
fi
if [[ -n "$current_version" ]]; then printf 'installed_version=%s\n' "$current_version"; else printf '%s\n' "installed_version=not-installed"; fi
printf 'requested_version=%s\n' "$TARGET_VERSION"
if [[ "$MODE" == "apply" ]]; then
  echo "Refreshing APT indexes using the configured signed repositories..."
  apt-get update
fi
downgrade=0
if [[ -n "$current_version" ]] && dpkg --compare-versions "$TARGET_VERSION" lt "$current_version"; then downgrade=1; fi
simulation_args=(-s --no-install-recommends --no-remove)
if (( downgrade == 1 )); then simulation_args+=(--allow-downgrades); fi
simulation_args+=(install "$PACKAGE=$TARGET_VERSION")
echo "Simulating exact package version transaction..."
if ! simulation_output="$(apt-get "\${simulation_args[@]}")"; then
  printf '%s\n' "$simulation_output" >&2
  echo "apt_simulation_failed_no_changes_made" >&2
  exit 70
fi
printf '%s\n' "$simulation_output"
unexpected_actions="$(printf '%s\n' "$simulation_output" | awk -v target="$PACKAGE" '
  /^(Inst|Remv|Purg|Conf) / {
    action=$1
    package=$2
    sub(/:.*/, "", package)
    if (package != target) print action " " $2
  }
')"
if [[ -n "$unexpected_actions" ]]; then
  printf 'unexpected_package_actions:\n%s\n' "$unexpected_actions" >&2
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
if (( downgrade == 1 )); then install_args+=(--allow-downgrades); fi
install_args+=(install "$PACKAGE=$TARGET_VERSION")
echo "Applying the exact version transaction..."
apt-get "\${install_args[@]}"
installed="$(dpkg-query -W -f='\${Version}' "$PACKAGE")"
[[ "$installed" == "$TARGET_VERSION" ]] || { echo "post_install_version_mismatch:expected=$TARGET_VERSION:actual=$installed" >&2; exit 70; }
printf 'installed_version_verified=%s\n' "$installed"
printf '%s\n' "No service was enabled or started and no node was enrolled."
