# Awaydesk: Remote AI Hub

**Take your work anywhere with Awaydesk.**

Awaydesk lets you use the Claude Code chats on your own PC from your phone, tablet or laptop.
Your chats stay on your PC. The other device is a window onto them, through a relay that cannot read the traffic.
It is free, it needs no sign-up, and it runs on Windows and macOS. On a Mac, "PC" on this page means your Mac.

![A phone showing the list of the Claude Code chats on your PC, with the chat that needs you at the top.](https://github.com/clumsyboss/awaydesk/raw/HEAD/extension/store/store-5-phone-chats.png)

## How to start

Awaydesk has no screen of its own. It is set up from the **Remote access** button in **Switcher for Claude Code**, which comes with it.

1. **Install Awaydesk.** VS Code installs Switcher for Claude Code along with it, and the Switcher's Accounts page opens at **Remote access**. (If you already have the Switcher, just press its orange **Remote access** button. The Switcher can also fetch Awaydesk for you.)
2. **Choose Get started, then read the short "What Remote access is" text,** tick the box and choose **Continue**. Your PC sets itself up and gets its own address and certificate. This takes a moment, and you can close the pop-up while it works.
3. **Scan the code** with the camera of your phone or tablet. On a laptop, or without a camera, open the link instead. Nothing to install on the other device: your chats open in its browser.

![The Welcome pop-up, Remote access to your chats, with the Get started button.](https://github.com/clumsyboss/awaydesk/raw/HEAD/extension/store/store-1-welcome.png)

![The Getting ready pop-up, showing Installing Awaydesk done and Setting up this PC in progress.](https://github.com/clumsyboss/awaydesk/raw/HEAD/extension/store/store-2-getting-ready.png)

![The Connect a device pop-up, with the code to scan with the camera of your phone or tablet and the link to open on a laptop.](https://github.com/clumsyboss/awaydesk/raw/HEAD/extension/store/store-3-code.png)

![The Your devices pop-up, with the Remote access switch on and a list of connected devices, each with a Remove button.](https://github.com/clumsyboss/awaydesk/raw/HEAD/extension/store/store-4-devices.png)

## What it can do

- **See your chats and answer Claude** from your phone, tablet or laptop, at home, at the office or on mobile data.
- **Switch accounts** from the other device, through Switcher for Claude Code.
- **Connect several devices,** each drawn as what it is. Remove any one of them at any time.
- **Turn Remote access off** with one switch. Your devices stay in the list but can't reach this PC until you turn it back on.
- **Reset the address** if you think someone else has it. Every device is removed and has to connect again.

## What it cannot do

- It cannot do anything you could not do sitting at your PC. It adds no new access to Claude and no new accounts.
- Your devices reach your PC only while the PC is on, awake and connected to the internet, and Awaydesk is running.
- It runs on Windows and on macOS (Apple silicon and Intel), in VS Code and in the editors built on it. Linux is planned for later, with no date yet.
- New slots are limited each week, so a new PC may have to wait. It waits and gets in by itself.
- Each PC may pass 2 GB a day, far more than chats need.

## Privacy in short

- Your chats, files and Claude logins never leave your PC.
- Everything between your device and your PC is encrypted from end to end, and the key never leaves your PC.
- No sign-up, no account. We keep no names, email addresses or internet addresses.
- Our servers know your PC only as a random number, and see when it is connected and how much data passes.
- "Disable Awaydesk" switches everything off, and can delete this PC's record on our servers at once. Otherwise the record is deleted after 180 days without contact.

Everything, exactly: the [privacy page](PRIVACY.md).

## Requirements

- Windows on a 64-bit PC, or a Mac with macOS 11 or later (Apple silicon or Intel).
- VS Code or VS Code Insiders, or an editor that installs extensions from Open VSX, such as Cursor, Windsurf or VSCodium.
- Claude Code installed on the PC and signed in.
- Switcher for Claude Code (installed with Awaydesk).
- An internet connection on the PC and on the other device.

## Commands

All of them are in the Command Palette, under **Awaydesk**.

- **Awaydesk: Remote access** opens the Remote access pop-up in the Switcher. **Awaydesk: Set up** opens it too.
- **Awaydesk: Show status** and **Awaydesk: Open log** show what Awaydesk is doing.
- **Awaydesk: Start** and **Awaydesk: Stop** start and stop the program that runs in the background.
- **Awaydesk: Remove everything** stops it, takes its helpers out of Claude Code's settings, stops it starting when you sign in to your computer and deletes its copy. You choose whether your devices and settings are kept.

## Disable or uninstall

- **Disable Awaydesk** (in the Remote access pop-up): every device is removed, Remote access is turned off, and Awaydesk stops and no longer starts when you sign in to your computer. Its helpers are taken out of Claude Code's settings. This PC keeps its certificate, so turning it on again later is quick. A box in the confirmation also deletes this PC's record on our servers; setting up again then counts as a new PC and may have to wait until tomorrow.
- **Uninstalling Awaydesk** removes what it put on your PC: it stops it, takes its helpers out of Claude Code's settings, stops it starting when you sign in to your computer and deletes its copy. It also asks our servers to delete this PC's record. If they cannot be reached at that moment, the record is deleted after 180 days without contact. While another editor on this PC still has Awaydesk, uninstalling it from one editor removes nothing.
- To remove Switcher for Claude Code too, uninstall Awaydesk first. VS Code does not remove the Switcher while Awaydesk needs it.

## Not made by Anthropic

Awaydesk is an independent tool. It is not made by, affiliated with or endorsed by Anthropic. It uses your own Claude subscription on your own PC, and your use of Claude stays under Anthropic's terms. Claude and Claude Code are trademarks of Anthropic.

## Report a problem

Found a problem or have an idea? Open an issue in this repository. To report a PC that is being used to harm others, write to abuse@awaydeskapp.com.
