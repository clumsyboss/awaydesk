# Privacy

**Awaydesk connects your phone, tablet or laptop to your own PC. Nothing else.**

This page says exactly what stays on your PC, what our two servers can see, what is kept and for how long, and how to delete it.

## In short

- Your chats, files and Claude logins never leave your PC.
- Everything between your device and your PC is encrypted from end to end. The key never leaves your PC.
- There is no sign-up and no account with us. We keep no names, no email addresses and no internet addresses.
- Our servers know your PC only as a random-looking number, and see when it is connected and how much data passes.
- "Disable Awaydesk" switches everything off, and can delete this PC's record on our servers at once. Otherwise the record is deleted after 180 days without contact.

## What stays on your PC

- Your chats, your files and your Claude logins never leave your PC.
- Claude runs on your PC, in the Claude Code you installed, on the accounts you signed in to there.
- Awaydesk adds no new access to Claude and no new accounts. A device can do only what you could do sitting at your PC.
- Only a device you have connected can sign in.

## How your device reaches your PC

- Your PC connects out to our relay. Your device connects to the relay too, and the relay passes the traffic between them.
- Everything between your device and your PC is encrypted from end to end. The key never leaves your PC. The relay only passes the sealed traffic along and cannot read it.
- To make the connection private, your PC gets a certificate from our certificate service, through a public certificate authority, as any website does.
- The one way around the encryption would be a false certificate for your PC. Every certificate is published in public logs, and your PC checks those logs and warns you if one appears that it did not ask for. So nobody can look unseen.

## What our two servers can see, to be exact

**The relay** sees:
- that a device and a PC are connected,
- the internet addresses they connect from,
- how much data passes.

**The certificate service** sees your PC's internet address when your PC asks it for something.

**Both** know your PC only as a random-looking number and keep a small record under it: its public key and the days it first and last connected.

- Internet addresses are held in memory only, never on disk.
- The companies that host our servers can see the same connection details.
- The company that runs the service's domain names sees name lookups, which come from each network's own name server, not from your PC directly.
- Your PC's number, and the times its certificates were made, are public for good, as they are for any website's certificate.

## What we do not keep

- No names, no email addresses and no internet addresses.
- No sign-up and no account with us.
- Nothing from your chats, files or logins: it never reaches us in a form we can read.

## How long things are kept

- A PC's record is deleted after 180 days without contact.
- "Disable Awaydesk", with its box ticked, deletes the record at once.
- A removed PC's number stays on a "removed" list for about three months, so that one setup code cannot be used again and again.

## You stay in control

In the Remote access pop-up of Switcher for Claude Code:

- **Turn Remote access off.** Your devices can't reach this PC over the internet until you turn it back on. They stay in the list.
- **Remove a device.** It can't use your chats any more. To use it again, connect it with a new code.
- **Reset the address.** Every device is removed and has to connect again.
- **Disable Awaydesk.** Every device is removed, Remote access is turned off, and Awaydesk stops and no longer starts with Windows. Its helpers are taken out of Claude Code's settings. This PC keeps its certificate and its record, so turning it on again later is quick.
- **Delete this PC's record.** Tick "Also delete this PC's record on our servers" when you disable Awaydesk, and the record is deleted at once. Setting up again then counts as a new PC, and may have to wait until tomorrow.
- **Uninstall Awaydesk.** It removes what it put on your PC and asks our servers to delete this PC's record. If they cannot be reached at that moment, the record is deleted after 180 days without contact.

## Fair use

- New slots are limited each week. If the week is full, your PC waits and gets in by itself.
- At launch, each internet connection can add 1 new PC a day and 3 a week.
- Each PC may pass 2 GB a day, far more than chats need.
- A PC used to harm others is switched off.

## Who runs it

Awaydesk is a personal project of one independent developer, who publishes the program and runs both servers. It is free to use.

## Not made by Anthropic

Awaydesk is an independent tool, not made by, affiliated with or endorsed by Anthropic. It uses your own Claude subscription on your own PC, and your use of Claude stays under Anthropic's terms.

## Contact

- Problems and questions: open an issue in this repository.
- To report a PC that is being used to harm others: abuse@awaydeskapp.com.

