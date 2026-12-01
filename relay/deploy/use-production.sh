#!/usr/bin/env bash
# hub-pipe: move the relay's own certificate from Let's Encrypt STAGING (the
# test service install.sh starts with) to the real Let's Encrypt. Run as root
# ON THE SERVER, once the staging certificate has worked:
#
#   bash /opt/hubpipe/current/deploy/use-production.sh
#
# It changes the certificate authority in /etc/hubpipe/config.json (a copy of
# the old file stays as config.json.staging), removes the stored staging
# certificate and staging account (the key stays), restarts the relay and
# waits until /v1/health answers with a certificate this server trusts.
set -euo pipefail

die() { echo "use-production: $*" >&2; exit 1; }

CONF=/etc/hubpipe/config.json
STAGING=https://acme-staging-v02.api.letsencrypt.org/directory
PRODUCTION=https://acme-v02.api.letsencrypt.org/directory

[ "$(id -u)" -eq 0 ] || die "run as root (sudo -i first)"
[ -f "$CONF" ] && [ -e /opt/hubpipe/current ] || die "hub-pipe is not installed"
grep -q "\"acmeDirectory\": *\"$STAGING\"" "$CONF" \
  || die "$CONF does not use Let's Encrypt staging; nothing to switch"

cp -p "$CONF" "$CONF.staging"
sed -i "s#\"acmeDirectory\": *\"$STAGING\"#\"acmeDirectory\": \"$PRODUCTION\"#" "$CONF"
if ! /usr/bin/node -e 'require(process.argv[1]).loadConfig(process.argv[2])' \
     /opt/hubpipe/current/src/config.js "$CONF"; then
  cp -p "$CONF.staging" "$CONF"
  die "the changed config was not valid; the old one is back"
fi
echo "== config now uses $PRODUCTION"

rm -f /var/lib/hubpipe/tls/cert.pem /var/lib/hubpipe/tls/account.pem
systemctl restart hubpipe

read -r RELAY_HOST FRONT_PORT < <(/usr/bin/node -e '
  const c = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  console.log((c.relayHost || "relay." + c.domain).toLowerCase(), (c.listen && c.listen.port) || 443);
' "$CONF")
echo "== waiting for a trusted certificate (up to two minutes)"
for _ in $(seq 1 60); do
  # No -k: this only passes once the real, trusted certificate is served.
  if curl -fsS --max-time 3 --resolve "$RELAY_HOST:$FRONT_PORT:127.0.0.1" "https://$RELAY_HOST:$FRONT_PORT/v1/health" 2>/dev/null; then
    echo
    echo | openssl s_client -connect "127.0.0.1:$FRONT_PORT" -servername "$RELAY_HOST" 2>/dev/null \
      | openssl x509 -noout -issuer -enddate
    echo "hub-pipe now uses the real Let's Encrypt certificate."
    exit 0
  fi
  sleep 2
done
echo "no trusted certificate yet. Look at: journalctl -u hubpipe -n 50 --no-pager" >&2
echo "To go back to staging: cp -p $CONF.staging $CONF && systemctl restart hubpipe" >&2
exit 1
