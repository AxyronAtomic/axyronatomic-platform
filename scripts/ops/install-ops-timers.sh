#!/usr/bin/env bash
set -euo pipefail
# Install/reconcile AXYRON ATOMIC ops timers (backup+verify, healthcheck). Reversible.
ROOT="/home/korzadi/axyronatomic-platform"
install -d -m 700 /var/backups/axyronatomic
install -d -m 750 /var/log/axyron-atomic
install -m 644 "$ROOT/infra/systemd/axyron-atomic-pg-backup.service" /etc/systemd/system/
install -m 644 "$ROOT/infra/systemd/axyron-atomic-pg-backup.timer" /etc/systemd/system/
install -m 644 "$ROOT/infra/systemd/axyron-atomic-healthcheck.service" /etc/systemd/system/
install -m 644 "$ROOT/infra/systemd/axyron-atomic-healthcheck.timer" /etc/systemd/system/
install -m 644 "$ROOT/infra/logrotate/axyron-atomic" /etc/logrotate.d/axyron-atomic
systemctl daemon-reload
systemctl enable --now axyron-atomic-pg-backup.timer axyron-atomic-healthcheck.timer
systemctl list-timers --all | grep axyron-atomic || true
echo "To revert: systemctl disable --now axyron-atomic-pg-backup.timer axyron-atomic-healthcheck.timer && rm -f /etc/systemd/system/axyron-atomic-*-{backup,healthcheck}.* /etc/logrotate.d/axyron-atomic"
