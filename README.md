# Awaydesk

Use the Claude Code chats on your PC from your phone, tablet or laptop. See your chats, answer Claude, and switch accounts.

This is an independent project. It is not made by, affiliated with or endorsed by Anthropic.

## What it is

The Hub is a small server that runs on your own PC, next to Claude Code. A device opens it as a web app. Claude keeps running on your PC, on the accounts you are signed in to there. Your chats, files and logins stay on the PC.

From a device you can:

- see every Claude Code chat on the PC, including the ones open in VS Code
- answer Claude: reply, stop a turn, and answer permission questions with Allow or Deny
- switch accounts, with Switcher for Claude Code installed

Showing the PC's screen and running your saved scripts are off until you turn them on, at the PC or over Tailscale. The PC's clipboard is on, except over Remote access, where it is off until you turn it on the same way.

## How a device reaches the PC

There are two ways.

**On the PC itself or over Tailscale.** The Hub listens on the PC and on its Tailscale address. Nothing else is needed.

**Over the internet ("Remote access").** The PC keeps outgoing connections open to a relay. The device connects to the relay, and the relay passes the traffic along. The encryption runs from the device to the PC and only the PC holds the key, so the relay cannot read or change anything. What the relay can see is that a device and a PC are connected, the internet addresses they connect from, and how much data passes.

Only a device you have paired gets past the Hub's front door. You pair it by scanning a QR code shown on the PC. You can remove a device, turn Remote access off or reset your address at any time.

The relay is in this repository too, in [`relay/`](relay/). You run your own.

## Run it

You need Node 22.12 or newer, and Claude Code installed and signed in. The Hub is built and tested on Windows and macOS.

```
npm install
npm start
```

`npm start` prints a link with a secret in it. Open it once on the device or on the PC, and the browser remembers it. Keep the link private: anyone who has it can run Claude on your PC.

To answer permission questions from chats open in VS Code, also run `npm run hooks:install`.

Notifications need an HTTPS address: Remote access, or `npm run https:on` over Tailscale.

To start the Hub when you sign in to Windows, or log in to your Mac, run `npm run autostart:on`.

## Remote access over the internet

You need a small Linux server for the relay, and a domain whose DNS is at Cloudflare.

1. Install the relay on the server. See [`relay/README.md`](relay/README.md).
2. On the PC, run `npm run pipe:setup`. It asks for your domain, the relay's address, the one-time code from the relay, and a Cloudflare token that may edit the DNS of that domain. It adds the DNS records the PC needs, and the PC then gets a certificate of its own.
3. Open the Hub on the PC with the link from `npm start`, go to Settings, Remote access, and press Connect a device. Scan the QR code with the device.

`npm run pipe:status` shows the state, `npm run pipe:off` turns Remote access off, and `npm run pipe:forget` removes this PC from the relay and removes its DNS records.

## Tests

```
npm test
```

## Related

[Switcher for Claude Code](https://github.com/clumsyboss/switcher-for-claude-code) is a VS Code extension that switches between Claude accounts and shows each account's limits. With it installed, the Hub shows those accounts and their limits too.

## Licence

MIT. See [LICENSE](LICENSE).
