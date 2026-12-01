#!/usr/bin/env bash
# hub-pipe: first install on a Debian or Ubuntu LTS server. Two ways:
#  - shared (the default): the server already runs other things (a web server
#    on 80 and 443, a database); the relay takes 8443, and 8081 on 127.0.0.1
#    for the certificate check passed on by the web server.
#  - dedicated (--dedicated): the server runs nothing else; the relay itself
#    listens on 443 and 80 on all addresses (IPv4 and IPv6), still as the
#    unprivileged hubpipe user (the unit's CAP_NET_BIND_SERVICE).
# Run as root ON THE SERVER, from an unpacked release file:
#
#   tar -xzf hubpipe-<version>-<commit>.tar.gz
#   ./hubpipe-<version>-<commit>/deploy/install.sh --domain example.org --email ops@example.org
#   ./hubpipe-<version>-<commit>/deploy/install.sh --dedicated --domain example.org --email ops@example.org
#
# Options:
#   --domain D          the tunnel domain (required); the relay is relay.D
#   --dedicated         a server of its own: ports 443 and 80 on all addresses
#                       (cannot be combined with --port or --http-port)
#   --email E           a role address for the certificate authority's expiry mail
#                       (required unless --cert-file and --key-file are given)
#   --port P            the relay's front port for phones and PCs (default 8443)
#   --http-port P       the port on 127.0.0.1 where the relay answers the certificate
#                       authority's HTTP-01 check, passed on by the web server that
#                       owns port 80 (default 8081)
#   --production        use Let's Encrypt production. Without it the STAGING service is used.
#   --cert-file F --key-file K
#                       use this certificate and key instead of Let's Encrypt
#                       (copied to /etc/hubpipe/tls; for tests and special cases)
#   --node-only         only install Node 22 (if needed) and stop; no other option needed
#   --no-start          install everything but do not start the service; start it
#                       later with: systemctl enable --now hubpipe
#   --service           a relay for the service (stage 2): PCs get in with the
#                       issuer's pass instead of an enrolment code, each PC gets a
#                       daily data allowance (2 GB), and the server rules for the
#                       service are set on every run: the journal kept 30 days,
#                       no core dumps for the relay, a stop if swap is not
#                       encrypted and the machine has no cgroup v2. For a server
#                       that runs nothing else.
#   --pass-key K        the issuer's pass key (base64url, as hubissuer prints it);
#                       needed with --service for a new config; give it twice
#                       during a key change
#
# It does: Node 22 from NodeSource (only if /usr/bin/node is not already
# Node 22), a hubpipe user with no shell, the release under /opt/hubpipe,
# config in /etc/hubpipe, state in /var/lib/hubpipe, the systemd unit, the
# hubpipe command, start, and a health check.
# It does NOT touch the firewall, SSH, the web server or automatic updates:
# it prints the firewall line for you to run yourself.
# Running it again is safe: it installs the release again and keeps the config.
set -euo pipefail

DOMAIN=""
EMAIL=""
PORT="8443"
HTTP_PORT="8081"
HTTP_HOST="127.0.0.1"
DEDICATED=""
PORT_GIVEN=""
CERT_FILE=""
KEY_FILE=""
ACME_DIR="https://acme-staging-v02.api.letsencrypt.org/directory"
NODE_ONLY=""
NO_START=""
SERVICE=""
PASS_KEYS=""

die() { echo "install: $*" >&2; exit 1; }
say() { echo "== $*"; }
need_arg() { [ $# -ge 2 ] && [ -n "$2" ] || die "$1 needs a value"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --domain) need_arg "$@"; DOMAIN="$2"; shift 2 ;;
    --email) need_arg "$@"; EMAIL="$2"; shift 2 ;;
    --port) need_arg "$@"; PORT="$2"; PORT_GIVEN=1; shift 2 ;;
    --http-port) need_arg "$@"; HTTP_PORT="$2"; PORT_GIVEN=1; shift 2 ;;
    --dedicated) DEDICATED=1; shift ;;
    --cert-file) need_arg "$@"; CERT_FILE="$2"; shift 2 ;;
    --key-file) need_arg "$@"; KEY_FILE="$2"; shift 2 ;;
    --production) ACME_DIR="https://acme-v02.api.letsencrypt.org/directory"; shift ;;
    --node-only) NODE_ONLY=1; shift ;;
    --no-start) NO_START=1; shift ;;
    --service) SERVICE=1; shift ;;
    --pass-key) need_arg "$@"; PASS_KEYS="$PASS_KEYS $2"; shift 2 ;;
    *) die "unknown option $1" ;;
  esac
done

[ "$(id -u)" -eq 0 ] || die "run as root (sudo -i first)"
if [ -n "$DEDICATED" ]; then
  [ -z "$PORT_GIVEN" ] || die "--dedicated uses ports 443 and 80; leave out --port and --http-port"
  PORT="443"; HTTP_PORT="80"; HTTP_HOST="::"
fi
if [ -z "$NODE_ONLY" ]; then
[ -n "$DOMAIN" ] || die "--domain is required"
DOMAIN="$(printf '%s' "$DOMAIN" | tr '[:upper:]' '[:lower:]')"
printf '%s' "$DOMAIN" | grep -Eq '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' || die "bad domain"
for p in "$PORT" "$HTTP_PORT"; do
  printf '%s' "$p" | grep -Eq '^[0-9]{1,5}$' && [ "$p" -ge 1 ] && [ "$p" -le 65535 ] || die "bad port $p"
done
[ "$PORT" != "$HTTP_PORT" ] || die "--port and --http-port must differ"
if [ -n "$CERT_FILE" ] || [ -n "$KEY_FILE" ]; then
  [ -r "$CERT_FILE" ] && [ -r "$KEY_FILE" ] || die "--cert-file and --key-file must both be readable files"
else
  [ -n "$EMAIL" ] || die "--email is required"
  printf '%s' "$EMAIL" | grep -Eq '^[^@[:space:]"\\]+@[^@[:space:]"\\]+$' || die "bad email"
fi
if [ -n "$PASS_KEYS" ]; then
  [ -n "$SERVICE" ] || die "--pass-key goes with --service"
  # shellcheck disable=SC2086
  set -- $PASS_KEYS
  [ $# -le 2 ] || die "at most two --pass-key"
  for k in "$@"; do printf '%s' "$k" | grep -Eq '^[A-Za-z0-9_-]{43}$' || die "bad pass key $k"; done
fi
[ -z "$SERVICE" ] || [ -n "$DEDICATED" ] || die "--service sets rules for the whole machine (the journal kept 30 days), so it is for a server that runs nothing else: add --dedicated"
if [ -n "$SERVICE" ] && [ -z "$PASS_KEYS" ] && [ ! -f /etc/hubpipe/config.json ]; then
  die "--service needs --pass-key (the issuer's pass key)"
fi
fi
[ -r /etc/os-release ] || die "not Debian or Ubuntu"
# shellcheck disable=SC1091
. /etc/os-release
case "${ID:-}" in debian|ubuntu) ;; *) die "not Debian or Ubuntu" ;; esac
[ -d /run/systemd/system ] || die "systemd is not running here"

# Swap areas whose disk is not encrypted: no crypt device in the lsblk -s
# chain of the swap device, or for a swap file of the device its file system is on.
# It fails when swapon cannot list the swap areas.
plain_swaps() {
  command -v swapon >/dev/null 2>&1 || return 0
  local list
  list="$(swapon --show=NAME,TYPE --noheadings --raw 2>/dev/null)" || return 1
  [ -n "$list" ] || return 0
  printf '%s\n' "$list" | while read -r name type; do
    dev="$name"
    if [ "$type" = "file" ]; then
      dev="$(findmnt -n -o SOURCE --target "$name" 2>/dev/null | sed 's/\[.*//' | head -n1)"
    fi
    if [ -z "$dev" ] || ! lsblk -s -n -r -o TYPE "$dev" 2>/dev/null | grep -qx 'crypt'; then
      echo "$name"
    fi
  done
}
SWAP_UNLISTED=""
PLAIN_SWAP="$(plain_swaps | tr '\n' ' ' | sed 's/ $//')" || SWAP_UNLISTED=1
CGROUP2=""
[ -f /sys/fs/cgroup/cgroup.controllers ] && CGROUP2=1
if [ -n "$SERVICE" ] && [ -z "$NODE_ONLY" ] && [ -n "$SWAP_UNLISTED" ] && [ -z "$CGROUP2" ]; then
  die "cannot list this server's swap areas (swapon --show failed), and it does not run cgroup v2, so the relay's memory (which holds addresses) could be written to an unencrypted swap. Make swapon --show work, or encrypt or turn off swap, then run this again."
fi
if [ -n "$SERVICE" ] && [ -z "$NODE_ONLY" ] && [ -n "$PLAIN_SWAP" ] && [ -z "$CGROUP2" ]; then
  die "this server swaps to $PLAIN_SWAP, which is not encrypted, and does not run cgroup v2, so the relay's memory (which holds addresses) could be written to disk. Encrypt that swap or turn it off (swapoff -a, and take it out of /etc/fstab), then run this again."
fi

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
[ -f "$SRC/package.json" ] && [ -f "$SRC/package-lock.json" ] && [ -f "$SRC/src/main.js" ] \
  || die "run from an unpacked hub-pipe release"
VERSION="$(sed -n 's/^  "version": "\([^"]*\)".*/\1/p' "$SRC/package.json" | head -n1)"
[ -n "$VERSION" ] || die "no version in package.json"

# Ports: refuse to start next to something else that already holds them.
if [ -z "$NODE_ONLY" ] && ! systemctl is-active --quiet hubpipe; then
  for p in "$PORT" "$HTTP_PORT"; do
    if [ -n "$(ss -Hltn "sport = :$p")" ]; then
      die "port $p is already in use by another program (see: ss -ltnp 'sport = :$p'); pick another with --port or --http-port"
    fi
  done
fi

install -d -m 0755 -o root -g root /opt/hubpipe /opt/hubpipe/releases
# What this script added to the system besides its own folders, for uninstall.sh.
ADDED=/opt/hubpipe/added-by-install

say "Node 22"
node22() { [ -x /usr/bin/node ] && /usr/bin/node --version | grep -q '^v22\.'; }
if node22; then
  echo "using the Node already installed: $(/usr/bin/node --version)"
else
  [ ! -e /usr/bin/node ] || die "/usr/bin/node is $(/usr/bin/node --version 2>/dev/null || echo unknown), not Node 22; this script will not replace it"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  missing=""
  for pkg in ca-certificates curl gnupg; do
    dpkg-query -W -f='${Status}' "$pkg" 2>/dev/null | grep -q 'install ok installed' || missing="$missing $pkg"
  done
  if [ -n "$missing" ]; then
    # shellcheck disable=SC2086
    apt-get install -y -q $missing
    echo "packages:$missing" >> "$ADDED"
  fi
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key \
    | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" \
    > /etc/apt/sources.list.d/nodesource.list
  echo "nodesource" >> "$ADDED"
  apt-get update -q
  apt-get install -y -q nodejs
  echo "packages: nodejs" >> "$ADDED"
  node22 || die "Node 22 did not install"
  echo "installed $(/usr/bin/node --version)"
fi
[ -x /usr/bin/npm ] || die "npm is missing next to /usr/bin/node"
if [ -n "$NODE_ONLY" ]; then
  echo "Node is ready. Next: the install without --node-only."
  exit 0
fi

say "hubpipe user, folders"
if ! id hubpipe >/dev/null 2>&1; then
  useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin hubpipe
fi
install -d -m 0750 -o root -g hubpipe /etc/hubpipe
install -d -m 0700 -o hubpipe -g hubpipe /var/lib/hubpipe

say "release $VERSION"
REL="/opt/hubpipe/releases/$VERSION-$(date -u +%Y%m%d%H%M%S)"
install -d -m 0755 "$REL"
cp -a "$SRC/package.json" "$SRC/package-lock.json" "$SRC/src" "$SRC/deploy" "$REL/"
NPM_CACHE="$(mktemp -d)"
(cd "$REL" && npm_config_cache="$NPM_CACHE" /usr/bin/npm ci --omit=dev --ignore-scripts --no-audit --no-fund --update-notifier=false --loglevel=error)
rm -rf "$NPM_CACHE"
chown -R root:root "$REL"
chmod -R go-w "$REL"
ln -sfn "$REL" /opt/hubpipe/current.new
mv -T /opt/hubpipe/current.new /opt/hubpipe/current

say "config"
if [ ! -f /etc/hubpipe/config.json ]; then
  if [ -n "$CERT_FILE" ]; then
    install -d -m 0750 -o root -g hubpipe /etc/hubpipe/tls
    install -m 0640 -o root -g hubpipe "$CERT_FILE" /etc/hubpipe/tls/cert.pem
    install -m 0640 -o root -g hubpipe "$KEY_FILE" /etc/hubpipe/tls/key.pem
    TLS_LINES='"acmeDirectory": null,
  "tls": { "certFile": "/etc/hubpipe/tls/cert.pem", "keyFile": "/etc/hubpipe/tls/key.pem" },'
  else
    TLS_LINES="\"acmeDirectory\": \"$ACME_DIR\",
  \"contactEmail\": \"$EMAIL\","
  fi
  SERVICE_LINES=""
  if [ -n "$SERVICE" ]; then
    # shellcheck disable=SC2086
    KEYS="$(printf '"%s", ' $PASS_KEYS | sed 's/, $//')"
    SERVICE_LINES="\"admission\": \"pass\",
  \"issuerPassKeys\": [ $KEYS ],
  \"limits\": { \"bytesPerDay\": 2000000000 },
  "
  fi
  cat > /etc/hubpipe/config.json <<EOF
{
  ${SERVICE_LINES}"domain": "$DOMAIN",
  "relayHost": "relay.$DOMAIN",
  $TLS_LINES
  "listen": { "host": "::", "port": $PORT, "httpHost": "$HTTP_HOST", "httpPort": $HTTP_PORT },
  "publicPort": $PORT,
  "stateDir": "/var/lib/hubpipe",
  "adminSocket": "/run/hubpipe/admin.sock"
}
EOF
  chown root:hubpipe /etc/hubpipe/config.json
  chmod 0640 /etc/hubpipe/config.json
else
  echo "keeping the existing /etc/hubpipe/config.json"
  if [ -n "$SERVICE" ]; then
    [ -z "$PASS_KEYS" ] || echo "NOTE: --pass-key is not written into an existing config; change issuerPassKeys in /etc/hubpipe/config.json yourself"
    /usr/bin/node -e '
      const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      if (c.admission !== "pass") console.log("NOTE: /etc/hubpipe/config.json does not say \"admission\": \"pass\"; this relay still admits PCs by enrolment code");
      if (!(c.limits && c.limits.bytesPerDay > 0)) console.log("NOTE: /etc/hubpipe/config.json has no limits.bytesPerDay; the service uses 2000000000 (2 GB a day per PC)");
    ' /etc/hubpipe/config.json
  fi
fi
/usr/bin/node -e 'require(process.argv[1]).loadConfig(process.argv[2])' \
  "$REL/src/config.js" /etc/hubpipe/config.json || die "/etc/hubpipe/config.json is not valid"

say "hubpipe command"
cat > /usr/local/bin/hubpipe <<'EOF'
#!/bin/sh
# Runs a hubpipe command as the hubpipe user (it owns the admin socket and state).
[ "$(id -u)" -eq 0 ] || { echo "hubpipe: run as root (sudo hubpipe ...)" >&2; exit 1; }
exec runuser -u hubpipe -- env HUBPIPE_CONFIG=/etc/hubpipe/config.json /usr/bin/node /opt/hubpipe/current/src/cli.js "$@"
EOF
chmod 0755 /usr/local/bin/hubpipe

# The firewall lines for the owner to run; this script never runs ufw.
ufw_lines() {
  echo "Not done by this script (run it yourself if you use ufw):"
  echo "  ufw allow $1/tcp comment hubpipe"
  # The certificate check port too, when the relay itself answers it from outside.
  local http80
  http80="$(/usr/bin/node -e '
    const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
    const l = c.listen || {};
    const host = l.httpHost || l.host || "::";
    const port = "httpPort" in l ? l.httpPort : 80;
    if (c.acmeDirectory && port && !/^(127\.|::1$|localhost$)/.test(host)) console.log(port);
  ' /etc/hubpipe/config.json)"
  [ -z "$http80" ] || echo "  ufw allow $http80/tcp comment hubpipe-cert-check"
  # A service relay: the firewall keeps no log of addresses.
  [ -z "$SERVICE" ] || echo "  ufw logging off"
}

# The service's server rules (stage 2 contract section 10, "The server") are
# set on every run with --service; an own-mode install prints them as advice only.
server_advice() {
  [ -z "$SERVICE" ] || return 0
  echo
  echo "Advice for a server that keeps no addresses (a service relay sets these; this install does not):"
  echo "  keep the journal 30 days: [Journal] MaxRetentionSec=30day in /etc/systemd/journald.conf.d/30-hub-retention.conf"
  [ -z "$PLAIN_SWAP" ] || echo "  swap $PLAIN_SWAP is not encrypted"
}

say "systemd"
install -m 0644 "$SRC/deploy/hubpipe.service" /etc/systemd/system/hubpipe.service
if [ -n "$SERVICE" ]; then
  say "server rules for the service"
  install -d -m 0755 /etc/systemd/journald.conf.d
  printf '[Journal]\nMaxRetentionSec=30day\n' > /etc/systemd/journald.conf.d/30-hub-retention.conf
  chmod 0644 /etc/systemd/journald.conf.d/30-hub-retention.conf
  grep -qx 'journald-retention' "$ADDED" 2>/dev/null || echo "journald-retention" >> "$ADDED"
  systemctl restart systemd-journald
  echo "the journal is kept 30 days"
  # update.sh replaces only hubpipe.service, so this drop-in stays.
  install -d -m 0755 /etc/systemd/system/hubpipe.service.d
  printf '[Service]\nLimitCORE=0\n' > /etc/systemd/system/hubpipe.service.d/service.conf
  chmod 0644 /etc/systemd/system/hubpipe.service.d/service.conf
  echo "no core dumps for the relay (LimitCORE=0)"
  if [ -n "$PLAIN_SWAP" ]; then
    echo "Advice: swap $PLAIN_SWAP is not encrypted. The relay's memory stays out of it (MemorySwapMax=0 under cgroup v2), but encrypting it keeps other programs' memory off the disk too."
  fi
fi
systemctl daemon-reload
if [ -n "$NO_START" ] && ! systemctl is-active --quiet hubpipe; then
  echo "installed, not started. Start it with: systemctl enable --now hubpipe"
  ufw_lines "$PORT"
  server_advice
  exit 0
fi
systemctl enable --quiet hubpipe
systemctl restart hubpipe

say "waiting for /v1/health"
read -r RELAY_HOST FRONT_PORT < <(/usr/bin/node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log((c.relayHost || "relay." + c.domain).toLowerCase(), (c.listen && c.listen.port) || 443);
' /etc/hubpipe/config.json)
ok=""
for _ in $(seq 1 30); do
  # -k: a liveness check on this machine only; a staging certificate is not trusted.
  if curl -kfsS --max-time 3 --resolve "$RELAY_HOST:$FRONT_PORT:127.0.0.1" "https://$RELAY_HOST:$FRONT_PORT/v1/health" 2>/dev/null; then
    echo
    ok=1; break
  fi
  sleep 2
done
if [ -n "$ok" ]; then
  echo "hub-pipe $VERSION is running on port $FRONT_PORT."
else
  echo "hub-pipe started but /v1/health does not answer yet (the certificate may still be on its way)." >&2
  echo "Look at: journalctl -u hubpipe -n 50" >&2
fi
case "$(grep -o 'acme-staging' /etc/hubpipe/config.json || true)" in
  acme-staging) echo "NOTE: this uses Let's Encrypt STAGING; browsers will not trust it. See RUNBOOK.md to switch." ;;
esac
echo
ufw_lines "$FRONT_PORT"
server_advice
