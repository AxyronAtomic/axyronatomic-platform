#!/usr/bin/env bash
# Read-only VPS inventory for AXYRON ATOMIC zero-cost migration planning.
# Does not print environment values, credentials, command arguments, file contents,
# database rows, Nginx configuration, SSH configuration, or secret material.
# Run from the existing repository checkout. No services are changed.

set -u
ROOT="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
cd "$ROOT" || exit 1

section() { printf '\n===== %s =====\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

section "HOST"
printf 'hostname='; hostname 2>/dev/null || true
printf 'kernel='; uname -sr 2>/dev/null || true
printf 'date_utc='; date -u '+%Y-%m-%dT%H:%M:%SZ' 2>/dev/null || true
printf 'cpu_threads='; getconf _NPROCESSORS_ONLN 2>/dev/null || true
if have free; then free -h 2>/dev/null | sed -n '1,2p'; fi
if have df; then df -hT 2>/dev/null | sed -n '1,8p'; fi

section "REPOSITORY"
printf 'root=%s\n' "$ROOT"
printf 'branch='; git branch --show-current 2>/dev/null || true
printf 'head='; git rev-parse HEAD 2>/dev/null || true
printf 'upstream='; git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || printf 'UNSET\n'
printf 'origin_master_tracking='; git rev-parse --abbrev-ref --symbolic-full-name 'master@{upstream}' 2>/dev/null || printf 'UNSET\n'
printf '\nworking_tree_status:\n'; git status --short --branch 2>/dev/null || true
printf '\ntracked_diff_summary:\n'; git diff --stat 2>/dev/null || true
printf '\nstaged_diff_summary:\n'; git diff --cached --stat 2>/dev/null || true

section "RUNTIMES"
for bin in node npm npx python3 pip3 git docker; do
  if have "$bin"; then
    case "$bin" in
      node) printf 'node='; node --version 2>/dev/null || true ;;
      npm) printf 'npm='; npm --version 2>/dev/null || true ;;
      python3) printf 'python3='; python3 --version 2>&1 || true ;;
      pip3) printf 'pip3='; pip3 --version 2>/dev/null | sed 's@ from .*@@' || true ;;
      git) printf 'git='; git --version 2>/dev/null || true ;;
      docker) printf 'docker='; docker --version 2>/dev/null || true ;;
    esac
  else
    printf '%s=NOT_INSTALLED_OR_NOT_IN_PATH\n' "$bin"
  fi
done

section "PROJECT ENVIRONMENT SHAPE"
printf 'lockfiles:\n'
for f in package-lock.json npm-shrinkwrap.json pnpm-lock.yaml yarn.lock; do
  [ ! -f "$ROOT/$f" ] || printf '%s\n' "$f"
done
printf 'python_virtualenv_directories:\n'
for d in "$ROOT/.venv" "$ROOT/venv" "$HOME/.venvs/axyron-native"; do
  [ ! -d "$d" ] || printf '%s exists\n' "$d"
done
printf 'environment_file_names_and_variable_names_only:\n'
find "$ROOT" -maxdepth 3 -type f \( -name '.env' -o -name '.env.*' \) -not -name '*.example' -print 2>/dev/null | while IFS= read -r f; do
  printf 'file=%s keys=' "${f#"$ROOT"/}"
  sed -n 's/^[[:space:]]*\([A-Za-z_][A-Za-z0-9_]*\)[[:space:]]*=.*/\1/p' "$f" 2>/dev/null | sort -u | paste -sd ',' -
done

section "RUNNING SERVICES (NAMES ONLY)"
if have systemctl; then
  systemctl list-units --type=service --state=running --no-legend --no-pager 2>/dev/null | awk '{print $1}' | sed -n '1,100p'
  printf '\nactive_timers:\n'
  systemctl list-timers --all --no-legend --no-pager 2>/dev/null | awk 'NR==1 {print; next} {print $NF}' | sed -n '1,100p'
else
  printf 'systemctl=UNAVAILABLE\n'
fi

section "LISTENING TCP PORTS (NO PROCESS ARGUMENTS)"
if have ss; then ss -lnt 2>/dev/null | sed -n '1,100p'; else printf 'ss=UNAVAILABLE\n'; fi

section "CONTAINERS AND VOLUMES (NAMES / IMAGE / PORTS ONLY)"
if have docker && docker info >/dev/null 2>&1; then
  docker ps --format 'container={{.Names}} image={{.Image}} status={{.Status}} ports={{.Ports}}' 2>/dev/null
  printf '\ndocker_volumes:\n'
  docker volume ls --format '{{.Name}}' 2>/dev/null
  printf '\ndocker_networks:\n'
  docker network ls --format '{{.Name}}' 2>/dev/null
else
  printf 'docker_daemon=UNAVAILABLE_OR_NOT_RUNNING\n'
fi

section "PROJECT DATA FOOTPRINT (SIZES ONLY)"
for d in "$ROOT/data" "$ROOT/training" "$ROOT/artifacts" "$ROOT/checkpoints" "$ROOT/logs" "$ROOT/backups"; do
  [ ! -e "$d" ] || du -sh "$d" 2>/dev/null || true
done

section "WEB / HOST CONFIGURATION FILE NAMES ONLY"
for d in /etc/nginx/sites-enabled /etc/nginx/conf.d /etc/systemd/system; do
  [ ! -d "$d" ] || { printf '%s\n' "$d"; find "$d" -maxdepth 1 -type f -printf '%f\n' 2>/dev/null | sort | sed -n '1,100p'; }
done
if have cloudflared; then printf 'cloudflared='; cloudflared --version 2>&1 | sed -n '1p'; else printf 'cloudflared=NOT_INSTALLED\n'; fi

section "END"
printf 'inventory_mode=READ_ONLY\n'
printf 'secret_values_printed=no\n'
printf 'services_modified=no\n'
printf 'data_modified=no\n'
