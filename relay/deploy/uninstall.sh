#!/usr/bin/env bash
# hub-pipe: remove the relay from this server. Run as root ON THE SERVER:
#
#   /opt/hubpipe/current/deploy/uninstall.sh              keeps /var/lib/hubpipe (the PCs' records),
#                                                         the user, and /etc/hubpipe/added-by-install
#   /opt/hubpipe/current/deploy/uninstall.sh --all        removes that too
#   /opt/hubpipe/current/deploy/uninstall.sh --all --remove-node
#                                                         also removes Node and the NodeSource
#                                                         package source, if install.sh added them
#
# It removes: the service and its unit, the hubpipe command, /opt/hubpipe,
# /etc/hubpipe, /run/hubpipe and the hubpipe user. It does not touch the
# firewall or the web server: remove those lines yourself.
set -euo pipefail

ALL=""
NODE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --all) ALL=1; shift ;;
    --remove-node) NODE=1; shift ;;
    *) echo "uninstall: unknown option $1" >&2; exit 1 ;;
  esac
done
[ "$(id -u)" -eq 0 ] || { echo "uninstall: run as root" >&2; exit 1; }

# Read what install.sh added before /opt/hubpipe goes (this script may live
# there; removing a running script's file is safe on Linux).
# A plain uninstall keeps that record in /etc/hubpipe (root's, not the
# relay's), so a later --all --remove-node still knows.
ADDED=""
KEEPFILE=/etc/hubpipe/added-by-install
[ -f /opt/hubpipe/added-by-install ] && ADDED="$(cat /opt/hubpipe/added-by-install)"
[ -f "$KEEPFILE" ] && ADDED="$(printf '%s\n%s' "$ADDED" "$(cat "$KEEPFILE")")"

echo "== service"
if [ -f /etc/systemd/system/hubpipe.service ]; then
  systemctl disable --now hubpipe 2>/dev/null || true
  rm -f /etc/systemd/system/hubpipe.service
  rm -rf /etc/systemd/system/hubpipe.service.d
  systemctl daemon-reload
  systemctl reset-failed hubpipe 2>/dev/null || true
fi

# The journal rule of install.sh --service, only when that script wrote it.
if printf '%s\n' "$ADDED" | grep -qx 'journald-retention'; then
  rm -f /etc/systemd/journald.conf.d/30-hub-retention.conf
  rmdir /etc/systemd/journald.conf.d 2>/dev/null || true
  systemctl restart systemd-journald
  echo "the journal is kept as the system's default again"
fi

echo "== files"
rm -f /usr/local/bin/hubpipe
rm -rf /opt/hubpipe /etc/hubpipe /run/hubpipe
# The journal rule is gone already; what Node needs stays, unless it went now.
KEEP="$(printf '%s\n' "$ADDED" | grep -v -x -e 'journald-retention' -e '' || true)"
if [ -z "$ALL" ] && [ -z "$NODE" ] && [ -n "$KEEP" ]; then
  install -d -m 0755 -o root -g root /etc/hubpipe
  printf '%s\n' "$KEEP" > "$KEEPFILE"
  echo "kept $KEEPFILE (what install.sh added, for a later --all --remove-node)"
fi
if [ -n "$ALL" ]; then
  rm -rf /var/lib/hubpipe
else
  [ -d /var/lib/hubpipe ] && echo "kept /var/lib/hubpipe (the PCs' records); run with --all to remove it"
fi

echo "== user"
if id hubpipe >/dev/null 2>&1; then
  if [ -n "$ALL" ]; then
    userdel hubpipe
  else
    echo "kept the hubpipe user (it owns /var/lib/hubpipe); run with --all to remove it"
  fi
fi

if [ -n "$NODE" ]; then
  echo "== Node"
  if printf '%s\n' "$ADDED" | grep -q '^nodesource$'; then
    export DEBIAN_FRONTEND=noninteractive
    pkgs="$(printf '%s\n' "$ADDED" | sed -n 's/^packages: *//p' | tr '\n' ' ')"
    # shellcheck disable=SC2086
    apt-get purge -y -q $pkgs
    rm -f /etc/apt/sources.list.d/nodesource.list /etc/apt/keyrings/nodesource.gpg
    apt-get update -q
  else
    echo "Node was already there before hub-pipe; left as it is"
  fi
fi
echo "hub-pipe removed."
exit 0
