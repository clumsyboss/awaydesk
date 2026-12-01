# hub-pipe runbook

The relay passes sealed TLS between phones and PCs. It holds no secret that unlocks a PC: its only secret is its own TLS key for `relay.<domain>`. If in doubt, rebuild it; PCs and phones reconnect by themselves.

Paths on the server:

| What | Where |
|---|---|
| Program | `/opt/hubpipe/current` (a link to `/opt/hubpipe/releases/<version>-<time>`) |
| Config | `/etc/hubpipe/config.json` |
| State (PCs, enrolment codes) | `/var/lib/hubpipe/state.json` |
| Own certificate, key, ACME account | `/var/lib/hubpipe/tls/` |
| Admin socket | `/run/hubpipe/admin.sock` |
| Service | `hubpipe.service` (systemd) |

## Make a release file

In the repository, with everything committed: `./deploy/pack.sh`. It writes `deploy/release/hubpipe-<version>-<commit>.tar.gz` (package files, `src/`, `deploy/`; no tests, no `.git`, no `node_modules`) and prints its SHA-256. Copy that one file to the server with `scp`.

## Install (once)

1. A Debian or Ubuntu LTS server with systemd. It may already run other things: the script does not touch the firewall, SSH, the web server or automatic updates.
2. DNS first: `relay.<domain>` A and AAAA to the server (DNS only, no proxy). The CAA records are written by the Hub: `npm run pipe:setup` on a PC adds them. At `relay` they are `0 issue "letsencrypt.org; validationmethods=http-01"` and `0 issuewild ";"`; at the domain, two records that let only that PC's own account issue, and only by DNS. You may add the two `relay` records yourself before the first certificate.
3. The web server that owns port 80 passes `http://relay.<domain>/.well-known/acme-challenge/*` to `127.0.0.1:8081` (see "Behind an existing Caddy" below).
4. As root, unpack the release file and run:
   ```
   tar -xzf hubpipe-<version>-<commit>.tar.gz
   bash hubpipe-<version>-<commit>/deploy/install.sh --domain <domain> --email <role address>
   ```
   Defaults: front port 8443 (`--port`), HTTP-01 port 8081 on 127.0.0.1 (`--http-port`), Let's Encrypt **staging** (add `--production` for the real one). It installs Node 22 from NodeSource only if `/usr/bin/node` is not Node 22 already, and refuses to start if a port is taken by another program. At the end it prints the firewall line (`ufw allow 8443/tcp`) for you to run.
5. Check that `/v1/health` answers (the browser will warn: staging is not trusted). Then switch to production (below).

## Install on a server of its own (`--dedicated`)

When the server runs nothing else, the relay itself listens on 443 (phones and PCs) and 80 (only the certificate authority's HTTP-01 check), on all addresses, IPv4 and IPv6. It still runs as the unprivileged `hubpipe` user: the unit gives it `CAP_NET_BIND_SERVICE` and nothing else. No web server is needed or assumed.

```
bash hubpipe-<version>-<commit>/deploy/install.sh --node-only
bash hubpipe-<version>-<commit>/deploy/install.sh --dedicated --domain <domain> --email <role address> --no-start
ufw allow 443/tcp comment hubpipe
ufw allow 80/tcp comment hubpipe-cert-check
systemctl enable --now hubpipe
```

`--dedicated` cannot be combined with `--port` or `--http-port`, and refuses if 443 or 80 is held by another program. The script never runs `ufw`; it prints the two lines above. Port 80 must be open before the first start, or the staging certificate cannot be issued (the relay then tries again after an hour; `systemctl restart hubpipe` tries at once).

Remove it all again: `bash /opt/hubpipe/current/deploy/uninstall.sh --all --remove-node` (without `--all` it keeps `/var/lib/hubpipe`, the user, and in `/etc/hubpipe/added-by-install` what the install added, so a later `--all --remove-node` still knows; `--remove-node` removes Node only if the install added it). Remove the firewall rule and the web server lines yourself.

## Switch from staging to production

```
sudo bash /opt/hubpipe/current/deploy/use-production.sh
```
It changes `acmeDirectory` in `/etc/hubpipe/config.json` (the old file stays as `config.json.staging`), removes the stored staging certificate and account (the key stays), restarts, and waits up to two minutes for `/v1/health` to answer with a certificate the server trusts (curl without `-k`), then prints the issuer and end date. It refuses if the config does not use staging. Without the script, the same by hand:
```
sudo sed -i 's#acme-staging-v02#acme-v02#' /etc/hubpipe/config.json
sudo rm /var/lib/hubpipe/tls/cert.pem /var/lib/hubpipe/tls/account.pem
sudo systemctl restart hubpipe
```
Which certificate is served: `echo | openssl s_client -connect 127.0.0.1:<port> -servername relay.<domain> 2>/dev/null | openssl x509 -noout -issuer -enddate` (staging issuers have `(STAGING)` in their name).
Then fix the CAA record for `relay` if it named the staging account.

## Update

Make a new release file, copy it to the server, and as root:
```
tar -xzf hubpipe-<version>-<commit>.tar.gz
bash hubpipe-<version>-<commit>/deploy/update.sh
```
It installs the new release beside the running one, restarts, checks `/v1/health`, and switches back by itself if the check fails. Config and state are kept. The five newest releases stay in `/opt/hubpipe/releases`. Phones see a blip of a few seconds.

## Read the log

```
journalctl -u hubpipe -n 100
journalctl -u hubpipe -f
```
Events: `start`, `stop`, `pc-online` / `pc-offline` (first 6 characters of the pcid), `limit` (at most once a minute per kind, with a count), `own-cert`, `error` (a code only). There is no phone address, host name or label in it, by design.

## Install for the service (`--service`)

A relay that the operator runs for everyone (stage 2). A PC does not enrol with a code typed here: it registers at the certificate service (the issuer), which signs it a pass for 7 days, and shows that pass when it signs in. The relay only checks passes with the issuer's public pass key; it can never make one. The server runs nothing else, so use it with `--dedicated`:

```
bash hubpipe-<version>-<commit>/deploy/install.sh --node-only
bash hubpipe-<version>-<commit>/deploy/install.sh --service --pass-key <issuer's pass key> --dedicated --domain <domain> --email <role address> --no-start
ufw logging off
ufw allow 443/tcp comment hubpipe
ufw allow 80/tcp comment hubpipe-cert-check
systemctl enable --now hubpipe
```

`--service` writes into a new `/etc/hubpipe/config.json`: `"admission": "pass"`, `"issuerPassKeys"` (the `--pass-key` given; twice during a key change) and a data allowance of 2 GB a day per PC (`"limits": { "bytesPerDay": 2000000000 }`). An existing config is kept as it is; the script says when it is not a pass config. On every run with `--service` it also sets the server's rules, because addresses held in memory must never reach a disk:

- the journal is kept 30 days: `/etc/systemd/journald.conf.d/30-hub-retention.conf` (`[Journal]`, `MaxRetentionSec=30day`), then `systemd-journald` is restarted;
- no core dumps for the relay: the drop-in `/etc/systemd/system/hubpipe.service.d/service.conf` (`[Service]`, `LimitCORE=0`); `update.sh` replaces only `hubpipe.service` and leaves it alone;
- swap: the unit keeps the relay out of swap (`MemorySwapMax=0`) wherever the machine runs cgroup v2. The script stops when the machine has no cgroup v2 and a swap area that is not encrypted; with cgroup v2 it only says so;
- the firewall keeps no log of addresses: `ufw logging off` (printed among the firewall lines; the script never runs `ufw`).

A plain install (no `--service`) does none of this; it only prints the journal and swap lines as advice.

What is different on a pass relay:

- `hubpipe enrol` prints "this relay admits PCs by the issuer's pass" and exits 1.
- A PC whose pass is missing, expired or does not verify gets `pass` and tries again with a new pass from the issuer. `hubpipe status` shows those refusals for the last hour by cause: `signature` (no listed key verifies it), `expired`, `other`; the log has them as `limit` lines `pass-denied-<cause>`, at most once a minute.
- **Pass key change:** add the new key to `issuerPassKeys` first (two keys) and restart; then switch the issuer to the new key; remove the old key here after 8 days. A rise in `signature` refusals meanwhile means the order was wrong.
- The state file holds first and last seen as UTC days (`"YYYY-MM-DD"`), not times. A relay changed from enrolment to pass converts its file at its first start.
- Retention: at start and once a UTC day, a PC not seen for more than 180 days and not blocked is deleted. When a run would delete more than half of the PCs (and at least 5), it deletes none, logs `retention-held` once a day and `hubpipe status` says so: check the server's clock, then `sudo hubpipe retention --force`.
- A block here acts at once. A block at the issuer (`sudo hubissuer block <pcid>`) means no new pass, so it reaches this relay within 7 days by itself; `hubissuer` prints the line to paste here: `sudo hubpipe block <pcid>`.

## Commands

All as `sudo hubpipe <command>`:

| Command | Does |
|---|---|
| `enrol` | prints a one-time enrolment code, valid 24 hours; give it to the PC's owner |
| `list` | every PC: pcid, online or not, blocked, first and last seen |
| `block <pcid>` | refuses the PC; ends its session and its phone connections at once |
| `unblock <pcid>` | allows it again |
| `forget <pcid>` | deletes the record; the PC needs a new enrolment code to come back |
| `status` | version, uptime, connection counts; on a pass relay also the `pass` refusals of the last hour by cause, and a held retention |
| `top` | pass relay only: for each PC today (UTC), bytes, phone connections and limit notices; from memory, gone on restart |
| `retention [--force]` | pass relay only: runs retention now; `--force` runs it even when it would delete more than half |

When the service is not running, `enrol`, `list`, `block`, `unblock` and `forget` change the state file directly; start the service afterwards.

## Renew the relay's own certificate by hand

It renews itself at two thirds of its lifetime and retries every hour on failure (see `own-cert` and `error` in the log). To force it:
```
sudo rm /var/lib/hubpipe/tls/cert.pem
sudo systemctl restart hubpipe
```
The key is kept. If you placed a certificate by hand (config `tls.certFile` and `tls.keyFile`), replace the files and run `sudo systemctl reload hubpipe`.

## Move to a new server

1. Install on the new server (above), stop it: `sudo systemctl stop hubpipe`.
2. Copy `/var/lib/hubpipe/state.json` from the old server (keep owner `hubpipe`, mode 600). The TLS folder need not move; a new certificate is fetched.
3. Repoint two DNS records: `relay` and every `*.<pcid>` A/AAAA to the new address (`pipe:setup` on each PC can do its own).
4. Start: `sudo systemctl start hubpipe`. PCs reconnect by themselves.

Without the state file, PCs simply enrol again with new codes.

## If the server is believed taken over

Nothing on it unlocks a PC: PCs keep their keys, phones talk TLS end to end with the PC. So:
1. Turn the server off at the provider.
2. Build a new one from scratch (do not copy anything but, if you trust it, `state.json`), new SSH keys.
3. Repoint DNS, and check the CAA records at the domain and at `relay` are unchanged. Each PC's Hub checks them every 6 hours and warns its owner; `npm run pipe:setup` on a PC writes them again.
4. Tell PC owners; they can use "Reset address" to change their label.

## Docker

`deploy/Dockerfile` and `deploy/docker-compose.example.yml` run the same program in a container: Node 22 on Alpine, user 1000 (not root), read-only root file system, all capabilities dropped, `no-new-privileges`, state in a volume, config mounted read-only, the admin socket in a tmpfs, a health check on `/v1/health`. Inside the container the ports are 8443 (front) and, for ACME only, 8080 (HTTP-01); publish them as you need. Commands: `docker compose exec hubpipe node src/cli.js enrol` (and `list`, `status`, `block <pcid>`, ...). Logs: `docker compose logs -f hubpipe`.

**Client addresses must reach the relay.** Behind anything that hides them (a layer-4 proxy, or Docker passing IPv6 to an IPv4-only container through its userland proxy) every client looks like one address, so the per-address cap (50 silent connections) becomes a cap for everyone and a few silent connections lock all phones out.
With Docker, give the container network IPv6 or publish no AAAA record; the systemd install (front port open directly) is not affected.

## Behind an existing Caddy on the same server

When a Caddy (or any web server) already owns ports 80 and 443 for other websites, the relay must not take them:

1. **Ports.** Run the relay's front listener on another port, for example 8443 (`listen.port`, published as `8443:8443`), and set `publicPort` to the same. PCs and phones then use `relay.<domain>:8443` and `<label>.<pcid>.<domain>:8443`. Do not publish port 80 for the relay.
2. **Its own certificate by HTTP-01 through Caddy (what install.sh sets up).** The relay keeps its own ACME client and answers the check on `127.0.0.1:8081`; Caddy passes only that path for the relay's name, over plain HTTP, and takes no certificate for it:
   ```
   http://relay.<domain> {
       handle /.well-known/acme-challenge/* {
           reverse_proxy 127.0.0.1:8081
       }
       handle {
           respond 404
       }
   }
   ```
   Check with `caddy validate --config <Caddyfile> --adapter caddyfile`, then `systemctl reload caddy` (a graceful reload; the other sites keep running). The CAA record for `relay` must allow `http-01`.
   **Or file mode:** Let Caddy obtain the certificate for `relay.<domain>` (a site block for that name; Caddy answers the CA's check on its own ports 80/443) and give the relay read-only access to the certificate and key files: mount them into the container and set `tls.certFile` and `tls.keyFile`, with `listen.httpPort` 0. The relay reads them at start and again when they change (checked every 30 seconds). Caddy keeps its key files readable only by its own user, so either copy them on renewal with a small hook into a folder readable by uid 1000, or give that uid read access; check this before relying on it. The CAA record for `relay` must allow the method Caddy uses (`http-01`, or add `tls-alpn-01`).
3. **Port 443 later**, so phones need no port number. Two ways, both without touching how Caddy serves the current websites:
   - **A second IP address** on the server, used only by the relay: publish `<second IP>:443:8443` and point `relay` and the `*.<pcid>` records at that address. Caddy must then listen only on the first address (its `default_bind` setting), which is a change to the live Caddy and should be planned with whoever runs it.
   - **Layer-4 routing by server name** in front: a Caddy build with the `layer4` plugin (or another TCP proxy) reads the server name and passes `relay.<domain>` and `*.<domain>` connections, unopened, to the relay's port, and everything else to the websites. This also changes the live Caddy (a different build and config) and makes the relay see the proxy's address instead of the phone's, which weakens the per-address limits. Not recommended without a separate test server first.
