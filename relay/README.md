# The relay

The relay lets a phone reach a [Remote CC Hub](../README.md) on a PC that has no public address.

The PC keeps outgoing connections open to the relay. Phones connect to the relay, and the relay passes their traffic to the PC. The encryption runs from the phone to the PC and only the PC holds the key, so the relay cannot read or change what passes through it.

## What it needs

- A Debian or Ubuntu LTS server with systemd and a public address. A small one is enough.
- A domain. The relay answers at `relay.<your domain>`, and each PC gets names of its own under the same domain. Point `relay.<your domain>` at the server (A and AAAA records, DNS only) before you install.
- Node 22 on the server. The install script adds it when the server has no Node, and stops when the server has another version.

## Install

Everything is in [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md): making a release file, installing it, switching from the practice certificate to the real one, updating, and reading the log.

In short, on your own computer:

```
bash deploy/pack.sh
```

Then copy the release file to the server and, as root on the server:

```
tar -xzf hubpipe-<version>-<commit>.tar.gz
bash hubpipe-<version>-<commit>/deploy/install.sh --node-only
bash hubpipe-<version>-<commit>/deploy/install.sh --dedicated --domain example.org --email you@example.org --no-start
ufw allow 443/tcp
ufw allow 80/tcp
systemctl enable --now hubpipe
```

Port 80 must be open before the first start, so the certificate can be issued. The first certificate is a practice one that browsers do not trust. When the relay answers, switch to the real one with `bash /opt/hubpipe/current/deploy/use-production.sh`.

Leave out `--dedicated` when the server already runs a web server on ports 80 and 443. The runbook explains both ways.

## Letting a PC in

A PC can only sign in after you give it a one-time code. Make one on the server with `sudo hubpipe enrol`. It is valid for 24 hours and works once. The person at the PC types it into `npm run pipe:setup`.

## What it keeps

A small state file with each PC's public key, a hash of its address label, when it was first and last seen, and whether you blocked it. It also keeps a hash of each one-time code not yet used. It keeps no traffic and no list of phone addresses.

## Tests

```
npm ci
npm test
```

## Licence

MIT. See [LICENSE](../LICENSE).
