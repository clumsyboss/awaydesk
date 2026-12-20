# Changelog

## 0.3.0

- **Nothing you type is lost when your PC can't be reached.** A message, an answer, a new chat or a sign-in code stays where you typed it, and you are told it wasn't sent. A message too large to send says so instead of disappearing.
- **You can see when your PC can't be reached.** A thin line at the top says so and goes away by itself when the connection is back. While the chat list loads, it says "Connecting to your PC…".
- **See how many chats need you.** The count shows on the app's icon and in the browser tab's title.
- **Remote access starts with a plain answer.** It says whether it is safe to use or what you need to do, the time of the next try stays in sight, and the technical lines fold under Technical details.
- **Adding a device with a code is easier.** It signs in by itself at the sixth digit, says why a code didn't work, and the code card counts down and has Copy code.
- **The Your devices list shows what each device is.** Each one has a phone, tablet or laptop icon and the day it was added.
- **The VS Code status bar says what needs attention.** It names the cause, such as "Remote access: no slot today", and **Awaydesk: Show status** starts with the same answer and says each problem once.
- **Awaydesk keeps running whatever a device sends.** More kinds of broken or very slow requests are turned away without stopping it.
- **Scrolling back through a long chat always loads earlier messages.** Before, a PC slow to read the chat could stop it.
- **Fixed: "Invalid Date" and a stray "0" on a chat.** A chat that was asking for permission said "Waiting for the reset" with no real time, and a lone 0 showed under a chat's title and in the chat list.
- **Fixed: an open chat after Awaydesk restarts.** It now shows what the chat list shows, such as Closed, instead of "This chat isn't here any more".
- **Other editors.** Awaydesk finds the Switcher and Claude Code in VS Code, VS Code Insiders, Cursor, Windsurf and VSCodium, and uninstalling it from one of them removes nothing while another still has it.

## 0.2.1

- Fixed: a malformed request could stop Awaydesk until it was started again.

## 0.2.0

**First release.** Use the Claude Code chats on your Windows PC from your phone, tablet or laptop.

- **Set up from Switcher for Claude Code.** Awaydesk has no screen of its own. Press the orange **Remote access** button in the Switcher and choose **Get started**, then read what Remote access is, tick the box and choose **Continue**. Installing Awaydesk from the store brings the Switcher with it and opens its pop-up once.
- **Connect a device by scanning a code** with a phone or tablet, or by opening a link on a laptop. Nothing to install on the device: your chats open in its browser. Only devices you have connected can get in.
- **Encrypted from end to end** between your device and your PC. The key never leaves your PC, and your PC watches the public certificate logs and warns you if a certificate appears that it did not ask for.
- **Free, with no sign-up.** Your PC registers itself with the Awaydesk (beta) service under a random number. New slots are limited each week; if the week is full, your PC waits and gets in by itself. Each PC may pass 2 GB a day.
- **You stay in control.** Turn Remote access off, remove a device, or reset the address (every device is removed). **Disable Awaydesk** switches everything off and keeps this PC's certificate, so turning it on again is quick; a box also deletes this PC's record on the Awaydesk (beta) service at once. Otherwise the record is deleted after 180 days without contact.
- **Uninstalling** removes what Awaydesk put on your PC, takes its helpers out of Claude Code's settings and asks the Awaydesk (beta) service to delete this PC's record.
- **Windows only for now.** Mac and Linux later.
- **Independent.** Not made by, affiliated with or endorsed by Anthropic.
