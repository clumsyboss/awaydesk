#!/usr/bin/env bash
# hub-pipe: switch to a new release and restart. Run as root ON THE SERVER,
# from the NEW unpacked release file, after install.sh has run once:
#
#   tar -xzf hubpipe-<version>-<commit>.tar.gz
#   ./hubpipe-<version>-<commit>/deploy/update.sh
#
# It installs the new release next to the running one, switches over,
# restarts and checks /v1/health. If the check fails it switches back to the
# previous release. Phones see a blip of a few seconds; PCs reconnect by
# themselves. The config and the state are kept as they are.
set -euo pipefail

die() { echo "update: $*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "run as root (sudo -i first)"
[ -f /etc/hubpipe/config.json ] && [ -e /opt/hubpipe/current ] || die "hub-pipe is not installed; run install.sh first"
[ -x /usr/bin/node ] && [ -x /usr/bin/npm ] || die "Node is missing at /usr/bin/node"

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "$SRC/package.json" ] && [ -f "$SRC/package-lock.json" ] && [ -f "$SRC/src/main.js" ] \
  || die "run from an unpacked hub-pipe release"
VERSION="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$SRC/package.json" | head -n1)"
[ -n "$VERSION" ] || die "no version in package.json"

PREV="$(readlink -f /opt/hubpipe/current || true)"
REL="/opt/hubpipe/releases/$VERSION-$(date -u +%Y%m%d%H%M%S)"
[ ! -e "$REL" ] || die "$REL is already there; wait a second and run again"

echo "== installing release $VERSION"
SWITCHED=""
NPM_CACHE=""
# If anything fails before the switch, remove the half-installed release.
cleanup() { rm -rf "$NPM_CACHE"; [ -n "$SWITCHED" ] || rm -rf "$REL"; }
trap cleanup EXIT
install -d -m 0755 "$REL"
cp -a "$SRC/package.json" "$SRC/package-lock.json" "$SRC/src" "$SRC/deploy" "$REL/"
NPM_CACHE="$(mktemp -d)"
(cd "$REL" && npm_config_cache="$NPM_CACHE" /usr/bin/npm ci --omit=dev --ignore-scripts --no-audit --no-fund --update-notifier=false --loglevel=error)
rm -rf "$NPM_CACHE"
chown -R root:root "$REL"
chmod -R go-w "$REL"
/usr/bin/node -e 'require(process.argv[1]).loadConfig(process.argv[2])' \
  "$REL/src/config.js" /etc/hubpipe/config.json || die "the new release does not accept /etc/hubpipe/config.json; nothing switched"

switch_to() {
  ln -sfn "$1" /opt/hubpipe/current.new
  mv -T /opt/hubpipe/current.new /opt/hubpipe/current
  install -m 0644 "$1/deploy/hubpipe.service" /etc/systemd/system/hubpipe.service
  systemctl daemon-reload
  systemctl restart hubpipe
}

read -r RELAY_HOST FRONT_PORT < <(/usr/bin/node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log((c.relayHost || "relay." + c.domain).toLowerCase(), (c.listen && c.listen.port) || 443);
' /etc/hubpipe/config.json)

healthy() {
  for _ in $(seq 1 20); do
    sleep 1
    # -k: a liveness check on this machine only.
    if systemctl is-active --quiet hubpipe \
       && curl -kfsS --max-time 3 --resolve "$RELAY_HOST:$FRONT_PORT:127.0.0.1" "https://$RELAY_HOST:$FRONT_PORT/v1/health" 2>/dev/null; then
      echo
      return 0
    fi
  done
  return 1
}

echo "== switching and restarting"
SWITCHED=1
switch_to "$REL"
if healthy; then
  echo "updated to $(basename "$REL")"
  # Keep the five newest releases (never the running one).
  find /opt/hubpipe/releases -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' \
    | sort -rn | tail -n +6 | cut -d' ' -f2- | { grep -vxF "$REL" || true; } | xargs -r rm -rf --
  exit 0
fi
echo "health check failed; switching back" >&2
if [ -n "$PREV" ] && [ -d "$PREV" ] && [ "$PREV" != "$REL" ]; then
  switch_to "$PREV"
  if healthy; then
    echo "back on $(basename "$PREV"), which answers again." >&2
  else
    echo "back on $(basename "$PREV"), but it does not answer either." >&2
  fi
fi
echo "see: journalctl -u hubpipe -n 50" >&2
exit 1
