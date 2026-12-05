#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

PACKAGE=axyron-compute-node-agent

if [[ ${EUID:-$(id -u)} -ne 0 ]]; then
  echo "must_run_as_root" >&2
  exit 77
fi
for tool in dpkg dpkg-query apt-get; do
  command -v "$tool" >/dev/null 2>&1 || { printf 'required_tool_missing:%s\n' "$tool" >&2; exit 69; }
done

printf '%s\n' "recovery_inspection=read_only"
printf '%s\n' "package=$PACKAGE"

record="$(dpkg-query -W -f='${db:Status-Abbrev}\t${Status}\t${Version}\n' "$PACKAGE" 2>/dev/null || true)"
if [[ -n "$record" ]]; then
  printf 'dpkg_record=%s\n' "$record"
else
  printf '%s\n' "dpkg_record=absent"
fi

printf '\n%s\n' "=== dpkg audit ==="
audit_output="$(dpkg --audit 2>&1)" || audit_status=$?
audit_status=${audit_status:-0}
if [[ -n "$audit_output" ]]; then
  printf '%s\n' "$audit_output"
else
  printf '%s\n' "dpkg_audit=clean"
fi
printf 'dpkg_audit_exit=%s\n' "$audit_status"

printf '\n%s\n' "=== simulated dependency repair ==="
simulation_output="$(apt-get -s --no-install-recommends -f install 2>&1)" || simulation_status=$?
simulation_status=${simulation_status:-0}
printf '%s\n' "$simulation_output"
printf 'apt_fix_simulation_exit=%s\n' "$simulation_status"

case "$record" in
  *$'\tinstall ok installed\t'*)
    printf '\n%s\n' "package_state=fully_installed"
    ;;
  *$'\tinstall ok unpacked\t'*|*$'\tinstall ok half-configured\t'*|*$'\tinstall ok half-installed\t'*|*$'\tinstall reinstreq '*)
    printf '\n%s\n' "package_state=incomplete_or_reinstallation_required"
    printf '%s\n' "operator_action=review dpkg audit and simulation; do not rerun installation blindly"
    ;;
  "")
    printf '\n%s\n' "package_state=not_registered_or_unavailable"
    ;;
  *)
    printf '\n%s\n' "package_state=other"
    ;;
esac

printf '\n%s\n' "No package, file, service, APT source, or node state was changed."
printf '%s\n' "This report is diagnostic only. It does not run dpkg --configure -a, apt-get --fix-broken, reinstall, downgrade, or remove packages."
printf '%s\n' "If repair is required, preserve this report, review the exact package transaction, and authorize a separate operator action."
if (( audit_status != 0 || simulation_status != 0 )); then
  exit 70
fi
