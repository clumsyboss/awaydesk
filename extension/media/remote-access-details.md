# What Remote access is: the full details

Remote access connects your phone, tablet or laptop to your own PC. Nothing else. Here is each point of the short text again, with everything behind it.

## Everything stays on your PC

Your chats, your files and your Claude logins never leave your PC. Claude runs on your PC, in the Claude Code you installed, on the accounts you signed in to there. Your device shows what is on your PC and sends your answers back to it. Nothing to install on the device: your chats open in its browser.

## Only your own devices get in

Only a device you have connected can sign in. You connect one by scanning a code from the Remote access pop-up, or by opening its link on a laptop. The code works once, for 10 minutes.

A connected device can do only what you could do sitting at your PC. Remote access adds no new access to Claude and no new accounts.

## We do not see your data

Everything between your device and your PC is encrypted from end to end, and the key never leaves your PC. Your PC and your device both connect to our relay, which only passes the sealed traffic along and cannot read it.

To make the connection private, your PC gets a certificate from our certificate service, as any website does. The one way around the encryption would be a false certificate for your PC. Every certificate is published in public logs, and your PC checks those logs and warns you if one appears that it did not ask for. So nobody can look unseen.

## No sign-up, no account

We keep no names, email addresses or internet addresses. There is no sign-up and no account with us.

Our two servers know your PC only as a random-looking number. To be exact:

- **The relay** sees that a device and a PC are connected, the internet addresses they connect from, and how much data passes.
- **The certificate service** sees your PC's internet address when your PC asks it for something.
- **Both** keep a small record under your PC's number: its public key and the days it first and last connected.
- Internet addresses are held in memory only, never on disk.
- The companies that host our servers can see the same connection details.
- Your PC's number, and the times its certificates were made, are public for good, as they are for any website's certificate.

## You stay in control

In this pop-up, at any time:

- **Turn Remote access off.** Your devices can't reach this PC over the internet until you turn it back on. They stay in the list.
- **Remove a device.** It can't use your chats any more until you connect it again with a new code.
- **Reset the address.** Every device is removed and has to connect again. Use it if you think someone else has the link.
- **Disable Awaydesk.** Every device is removed, Remote access is turned off, and Awaydesk stops and no longer starts when you sign in to your computer. This PC keeps its certificate, so turning it on again later is quick.
- **Delete this PC's record.** Tick "Also delete this PC's record on our servers" when you disable Awaydesk, and it is deleted at once. Setting up again then counts as a new PC, and may have to wait until tomorrow.

Otherwise the record is deleted after 180 days without contact. Uninstalling Awaydesk also asks our servers to delete it.

## Fair use

New slots are limited each week. If the week is full, your PC waits and gets in by itself. At launch, each internet connection can add 1 new PC a day and 3 a week.

Each PC may pass 2 GB a day, far more than chats need. A PC used to harm others is switched off. Reports go to abuse@awaydeskapp.com.

## Not made by Anthropic

Remote access is an independent tool, not affiliated with or endorsed by Anthropic. It uses your own Claude subscription on your own PC, and your use of Claude stays under Anthropic's terms.

## The privacy page

All of this, with a few more facts (such as how long a removed PC's number is kept), is on Awaydesk's privacy page: [PRIVACY.md](https://github.com/clumsyboss/awaydesk/blob/HEAD/PRIVACY.md) in the public `awaydesk` repository.
