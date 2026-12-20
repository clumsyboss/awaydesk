import { clip, folderName, titleOf } from "./format"
import { alsoRuns, commandOf, COPY_TO_PC, PC_TITLES, type PcKey } from "./pc"
import { whenText } from "./schedules"
import { resetClock } from "./waiting"
import type {
  AccountSetting,
  Device,
  Pickup,
  Question,
  Schedule,
  Session,
  WaitingChat,
} from "./types"

export type Confirmation = {
  title: string
  description: string
  details?: { label: string; value: string }[]
  quote?: string
  confirm: string
  destructive?: boolean
  dontAsk?: string
}

const quoteOf = (text: string) =>
  text.trim() ? clip(text.trim(), 600) : undefined
const where = (s: Session) => s.source || "VS Code"
const withFiles = (files: string) =>
  files ? [{ label: "Attached", value: files }] : []

function pickupNote(p?: Pickup) {
  if (!p) return ""
  const live = p.account ?? "the live account"
  if (p.pin && p.why) {
    const pin = p.pin
    const reason = {
      none: `${pin} has no pinning login`,
      ending: `${pin}'s pinning login ends within the hour`,
      ended: `${pin}'s pinning login has ended`,
      missing: `${pin}'s pinning login isn't on this PC any more`,
    }[p.why]
    return `${reason}, so this runs on ${live}.`
  }
  if (p.pin)
    return `It's pinned to ${p.pin}, so it runs on that account's pinning login, as it does in VS Code.`
  return `It isn't pinned to an account, so it runs on ${live}, as it does in VS Code.`
}
const pickupDetails = (p?: Pickup) =>
  p?.account ? [{ label: "Account", value: p.account }] : []

export const confirmations = {
  archive: (title: string): Confirmation => ({
    title: "Archive this chat?",
    description:
      "It moves to Archived at the bottom of the list, on every device. Nothing is deleted from the PC, and you can bring it back from there.",
    quote: title,
    confirm: "Archive",
  }),

  deletePrompt: (title: string): Confirmation => ({
    title: "Delete this saved prompt?",
    description:
      "It is removed from your saved prompts on every device. This can't be undone.",
    quote: title,
    confirm: "Delete",
    destructive: true,
  }),

  start: (o: {
    text: string
    cwd: string
    account: string
    model: string
    mode: string
    files: string
  }): Confirmation => ({
    title: "Start this chat?",
    description: "Claude starts working on this PC straight away.",
    details: [
      { label: "Folder", value: o.cwd },
      { label: "Account", value: o.account },
      { label: "Model", value: o.model },
      { label: "Permissions", value: o.mode },
      ...withFiles(o.files),
    ],
    quote: quoteOf(o.text),
    confirm: "Start",
  }),

  sendToInbox: (s: Session, text: string, files: string): Confirmation => ({
    title: `Send this to the chat in ${where(s)}?`,
    description:
      "It arrives there as a message from Awaydesk, saying you typed it on your phone. Claude in that chat reads it and may act on it." +
      (files
        ? " What's attached goes as where it's kept on this PC, for Claude there to open."
        : ""),
    details: withFiles(files),
    quote: quoteOf(text),
    confirm: "Send",
  }),

  continueHere: (
    s: Session,
    text: string,
    files: string,
    scheduled = 0
  ): Confirmation => ({
    title: "Continue here, as a copy?",
    description:
      `A new chat starts with everything “${titleOf(s)}” has said so far, run by the hub on this PC. The chat in ${where(s)} stays as it was. Both work in ${folderName(s.cwd)}, so files changed by one change for the other too. ${
        scheduled
          ? `The ${scheduled === 1 ? "scheduled message" : `${scheduled} scheduled messages`} for it still go to the chat in ${where(s)}, not to the copy. `
          : ""
      }${pickupNote(s.pickup)}`.trim(),
    details: [...pickupDetails(s.pickup), ...withFiles(files)],
    quote: quoteOf(text),
    confirm: "Continue here",
  }),

  resume: (s: Session, text: string, files: string): Confirmation => ({
    title: "Resume this chat here?",
    description:
      `The same chat carries on, run by the hub on this PC, with the model and permissions it had. If it's opened in VS Code again, the hub lets go of it. ${pickupNote(s.pickup)}`.trim(),
    details: [...pickupDetails(s.pickup), ...withFiles(files)],
    quote: quoteOf(text),
    confirm: "Resume",
  }),

  schedule: (o: {
    title: string
    at: number
    text: string
    files: string
    reset: boolean
    moves?: boolean
    elsewhere: string | null
    folder?: string | null
    pcTime?: string | null
  }): Confirmation => ({
    title: `Send this to “${o.title}” at ${whenText(o.at)}?`,
    description:
      (o.reset
        ? o.moves
          ? "It goes once the chat has moved to the other account and carried on, "
          : "It goes instead of auto-continue's “continue”, once the account has room again, "
        : "It goes then, ") +
      "from the hub on this PC, as a message from your phone." +
      (o.elsewhere
        ? ` It arrives in ${o.elsewhere} as a message from Awaydesk, saying you scheduled it from your phone.`
        : " If the hub restarts before then, this can't be sent: resume the chat before its time and it still goes.") +
      " If the chat is busy, or waiting for you, it waits up to 2 hours. If the hub was off or the PC asleep and it's more than 30 minutes late, it isn't sent, and shows as missed. Until then you can change it or cancel it.",
    details: [
      ...(o.reset ? [{ label: "When", value: "After the limit resets" }] : []),
      { label: "Day and time", value: whenText(o.at) },
      ...(o.pcTime ? [{ label: "On the PC", value: o.pcTime }] : []),
      ...(o.folder ? [{ label: "Folder", value: o.folder }] : []),
      ...withFiles(o.files),
    ],
    quote: quoteOf(o.text),
    confirm: "Schedule",
  }),

  editSchedule: (s: Schedule, at: number, text: string): Confirmation => ({
    title: `Change this to ${whenText(at)}?`,
    description: `The message to “${s.title}” is saved with its new time and words. It hasn't been sent.`,
    quote: quoteOf(text),
    confirm: "Save",
  }),

  cancelSchedule: (s: Schedule): Confirmation => ({
    title: "Cancel this message?",
    description: `It won't be sent to “${s.title}” at ${whenText(s.at)}. It's taken off the list.`,
    quote: quoteOf(s.text),
    confirm: "Cancel the message",
    destructive: true,
  }),

  clearSchedule: (s: Schedule): Confirmation => ({
    title: "Remove this from the list?",
    description: `It only clears the note here. What happened to the message to “${s.title}” stays as it is.`,
    confirm: "Remove",
  }),

  stop: (s: Session): Confirmation => ({
    title: "Stop Claude?",
    description: `Claude stops what it's doing in “${titleOf(s)}” right now. The chat stays, and you can carry on with a new message.`,
    confirm: "Stop",
    destructive: true,
  }),

  allow: (title: string, detail?: string): Confirmation => ({
    title: "Allow this?",
    description: title,
    quote: detail ? clip(detail, 1200) : undefined,
    confirm: "Allow",
  }),

  deny: (title: string): Confirmation => ({
    title: "Deny this?",
    description: `${title}. Claude is told no, and carries on without it.`,
    confirm: "Deny",
    destructive: true,
  }),

  answer: (
    questions: Question[],
    answers: Record<string, string | string[]>
  ): Confirmation => ({
    title: questions.length > 1 ? "Send these answers?" : "Send this answer?",
    description: "Claude carries on with them.",
    details: questions.map((q) => {
      const a = answers[q.question]
      return {
        label: q.header || q.question,
        value: Array.isArray(a) ? a.join(", ") : a,
      }
    }),
    confirm: "Send",
  }),

  leaveUnanswered: (): Confirmation => ({
    title: "Leave the questions unanswered?",
    description:
      "Claude is told you didn't answer, and carries on without your answers.",
    confirm: "Don't answer",
    destructive: true,
  }),

  away: (on: boolean): Confirmation =>
    on
      ? {
          title: "Turn on I'm away?",
          description:
            "Claude's multiple-choice questions from VS Code chats come to the device instead of the PC. One left for 10 minutes goes back to the PC.",
          confirm: "Turn on",
        }
      : {
          title: "Turn off I'm away?",
          description:
            "Questions show in VS Code again, and any waiting on the device go back to the PC now.",
          confirm: "Turn off",
        },

  notifications: (on: boolean): Confirmation =>
    on
      ? {
          title: "Turn on notifications on this device?",
          description:
            "The hub pings this device when a chat needs you or finishes, or news of your limits comes, even with the app closed. Each says only what it is about. The browser asks for permission next.",
          confirm: "Turn on",
        }
      : {
          title: "Turn off notifications on this device?",
          description:
            "This device stops getting pings. Your other devices keep theirs.",
          confirm: "Turn off",
        },

  stopWaiting: (w: WaitingChat): Confirmation => ({
    title: "Stop waiting for this chat?",
    description: `Auto-continue stops holding “${w.title}” for the reset. It stays stopped at the limit, and nothing is sent to it. You can continue it yourself, in VS Code or here, whenever you like.`,
    details: [
      ...(w.account ? [{ label: "Account", value: w.account }] : []),
      { label: "Limit", value: w.waitsFor },
      {
        label: w.to ? `${w.to} has room` : "Resets",
        value: resetClock(w.resetAt),
      },
    ],
    confirm: "Stop waiting",
    destructive: true,
  }),

  switchAccount: (label: string): Confirmation => ({
    title: `Switch to ${label}?`,
    description:
      "Claude Code on the PC uses it from now on: open chats move to it with their next message. Windows pinned to another account stay on theirs. The Switcher saves the current login first, as it does in VS Code.",
    confirm: "Switch",
  }),

  startSession: (label: string): Confirmation => ({
    title: `Start a 5-hour session for ${label}?`,
    description:
      "The Switcher sends one tiny message as this account (on Haiku), so its 5-hour window starts now and resets 5 hours from now.",
    confirm: "Start",
  }),

  accountSetting: (label: string, setting: AccountSetting): Confirmation => {
    switch (setting.key) {
      case "label":
        return {
          title: `Rename ${label}?`,
          description: `It's called “${setting.value.trim()}” in the Switcher, here and in VS Code.`,
          confirm: "Rename",
        }
      case "color":
        return {
          title: `Change ${label}'s colour?`,
          description: `Its colour becomes ${setting.value ?? "plain"}, here and in VS Code.`,
          confirm: "Change",
        }
      case "remote":
        return setting.value
          ? {
              title: `Turn on Remote Control for ${label}?`,
              description:
                "Chats on this account can be reached from claude.ai and the Claude app again. Chats already running keep their current connection until restarted.",
              confirm: "Turn on",
            }
          : {
              title: `Turn off Remote Control for ${label}?`,
              description:
                "Chats on this account can't be reached from claude.ai or the Claude app. Chats already running keep their current connection until restarted.",
              confirm: "Turn off",
              destructive: true,
            }
      case "artifacts":
        return setting.value
          ? {
              title: `Turn on Artifacts for ${label}?`,
              description:
                "Claude can make artifacts in this account's chats, where Anthropic offers them. New chats follow it.",
              confirm: "Turn on",
            }
          : {
              title: `Turn off Artifacts for ${label}?`,
              description:
                "Claude won't make artifacts in this account's chats. New chats follow it.",
              confirm: "Turn off",
              destructive: true,
            }
      case "keepAlive":
        return setting.value
          ? {
              title: `Turn on Keep alive for ${label}?`,
              description:
                "As soon as its 5-hour window ends, the Switcher sends its tiny message so the next one starts straight away. It runs while VS Code is open on the PC.",
              confirm: "Turn on",
            }
          : {
              title: `Turn off Keep alive for ${label}?`,
              description:
                "Its 5-hour windows start when it's next used, not straight away.",
              confirm: "Turn off",
            }
    }
  },

  signInAgain: (label: string, keepsOld: boolean): Confirmation => ({
    title: `Sign ${label} in again?`,
    description:
      "Claude Code's sign-in starts on the PC. You open its page here, approve, and paste the code it shows. The new login becomes the main one" +
      (keepsOld
        ? "; the previous one is kept for pinned chats and folders, if it's still good."
        : "; the previous one is dropped."),
    confirm: "Start signing in",
  }),

  addPinningLogin: (label: string, replaces: boolean): Confirmation => ({
    title: replaces
      ? `Get a new pinning login for ${label}?`
      : `Add a pinning login for ${label}?`,
    description:
      "Claude Code's sign-in starts on the PC. You open its page here, approve, and paste the code it shows. Sign in to the same account: pinned chats and folders use this second login" +
      (replaces ? ", in place of the one they have now." : "."),
    confirm: "Start signing in",
  }),

  cancelSignIn: (label: string): Confirmation => ({
    title: `Stop signing in ${label}?`,
    description: "The sign-in on the PC stops, and nothing is saved.",
    confirm: "Stop",
    destructive: true,
  }),

  sendSignInCode: (label: string): Confirmation => ({
    title: "Send this code?",
    description: `It goes to Claude Code on the PC, which finishes signing in ${label}. The Switcher then checks it's the same account before saving it.`,
    confirm: "Send",
  }),

  pinChat: (s: Session, label: string): Confirmation => ({
    title: `Pin “${titleOf(s)}” to ${label}?`,
    description: `It moves to ${label}'s pinning login when its current reply finishes. Work in progress isn't interrupted. If the chat is open in VS Code, its tab closes and opens again on that account.`,
    confirm: "Pin",
  }),

  unpinChat: (s: Session): Confirmation => ({
    title: `Unpin “${titleOf(s)}”?`,
    description: s.pinned
      ? `It leaves ${s.pinned.label}'s pinning login when its current reply finishes. It then uses the active account, unless its folder is pinned to another one (the answer says which). Work in progress isn't interrupted.`
      : "It uses the active account again when its current reply finishes, unless its folder is pinned to another one. Work in progress isn't interrupted.",
    confirm: "Unpin",
  }),

  autoContinue: (what: string): Confirmation => ({
    title: "Change what happens at a limit?",
    description: `From now on: ${what}`,
    confirm: "Change",
  }),

  updateUsage: (): Confirmation => ({
    title: "Update every account's usage now?",
    description:
      "The Switcher asks for each saved account's figures again, renewing any login that's due, as Update usage does in VS Code.",
    confirm: "Update",
  }),

  shareApp: (
    name: string,
    port: number,
    program?: string,
    pipe = false
  ): Confirmation => ({
    title: `Share ${name} with your device?`,
    description: pipe
      ? "Only devices you have signed in can open it, through Remote access. It stops after 2 hours unused."
      : "Only your devices on Tailscale can reach it; it stops after 2 hours unused.",
    details: [
      { label: "Page on the PC", value: `Port ${port}${program ? " · " + program : ""}` },
    ],
    confirm: "Share",
  }),

  stopSharing: (name: string): Confirmation => ({
    title: `Stop sharing ${name}?`,
    description:
      "Your device can't reach it any more. You can share it again whenever you like.",
    confirm: "Stop sharing",
    destructive: true,
  }),

  openUrlOnPc: (name: string, url: string): Confirmation => ({
    title: `Open ${name} on the PC?`,
    description: "It opens in the PC's usual browser, on the screen of the PC.",
    details: [{ label: "Address", value: url }],
    confirm: "Open on the PC",
  }),

  openFileOnPc: (name: string, line?: number | null): Confirmation => ({
    title: line
      ? `Open ${name} at line ${line} in VS Code on the PC?`
      : `Open ${name} in VS Code on the PC?`,
    description: "It opens on the screen of the PC, in VS Code.",
    confirm: "Open in VS Code",
  }),

  pairLink: (): Confirmation => ({
    title: "Make a pairing code?",
    description:
      "Anyone who scans it or opens its link in the next 10 minutes is signed in, and can use Claude on this PC. The code works once. Only show it to your own device.",
    confirm: "Make a code",
  }),

  pairCode: (): Confirmation => ({
    title: "Make a sign-in code?",
    description:
      "Anyone who types it on the hub's page in the next 10 minutes is signed in, and can use Claude on this PC. Only type it on your own device.",
    confirm: "Make a code",
  }),

  phoneAccess: (on: boolean, overPipe = false): Confirmation =>
    on
      ? {
          title: "Turn Remote access on?",
          description:
            "This PC connects to the relay, and a device you have connected can reach it from anywhere. Nothing is shared with a device until you connect it with a QR code.",
          confirm: "Turn on",
        }
      : {
          title: "Turn Remote access off?",
          description:
            "Devices can't reach this PC over the internet any more. Tailscale and the PC itself are not affected. Pages shared through Remote access stop too." +
            (overPipe
              ? " You are using Remote access on this device, so this device loses its connection as soon as you confirm. To get back in, turn Remote access on again at the PC or over Tailscale."
              : ""),
          confirm: "Turn off",
          destructive: true,
        },

  resetPhoneAddress: (overPipe = false): Confirmation => ({
    title: "Reset the address?",
    description:
      "Remote access gets a new secret address, and the old one stops working at once. Every device is removed and has to be connected again with a new QR code, and a code that is still waiting stops working. Pages shared through Remote access stop too." +
      (overPipe
        ? " This device is connected through Remote access, so it loses its connection now."
        : ""),
    confirm: "Reset address",
    destructive: true,
  }),

  pcAccess: (key: PcKey, on: boolean, running = 0): Confirmation => {
    if (!on)
      return {
        title: `Turn off ${PC_TITLES[key]}?`,
        description:
          key === "screen"
            ? "The device can't look at the PC's screen any more."
            : key === "clipboard"
              ? "The device can't read or fill the PC's clipboard any more. Clipboard over Remote access goes off with it, and stays off until you turn it on again."
              : key === "clipboardPipe"
                ? "A device that comes through Remote access can't read or fill the PC's clipboard any more. At the PC and over Tailscale it still can."
                : "The device can't run project scripts on the PC any more." +
              (running ? ` ${running === 1 ? "One script is" : `${running} scripts are`} running now: you are asked next whether to stop ${running === 1 ? "it" : "them"}.` : ""),
        confirm: "Turn off",
      }
    return {
      title: `Turn on ${PC_TITLES[key]}?`,
      description:
        key === "screen"
          ? "Any device signed in to this hub can take a picture of everything showing on the PC's screens, whatever is open there (mail, banking, passwords). Pictures are kept for 10 minutes, then deleted."
          : key === "clipboard"
            ? "Any signed-in device can read what you last copied on the PC (passwords included) and replace it with text from the device. A device that comes through Remote access still can't, until you also turn on Clipboard over Remote access."
            : key === "clipboardPipe"
              ? "A device that comes through Remote access, from anywhere on the internet, can read what you last copied on the PC (passwords included) and replace it with text from the device."
              : "Any signed-in device can run the scripts in a chat's own project folder (npm run ...) on the PC, with that folder's permissions. Only scripts already in the project's package.json can be run.",
      confirm: "Turn on",
    }
  },

  stopRunsToo: (n: number): Confirmation => ({
    title: n === 1 ? "Also stop the running script?" : `Also stop the ${n} running scripts?`,
    description:
      n === 1
        ? "It and everything it started on the PC are stopped right now. If you keep it, it carries on, and you can still watch and stop it from the device."
        : "They and everything they started on the PC are stopped right now. If you keep them, they carry on, and you can still watch and stop them from the device.",
    confirm: n === 1 ? "Stop it" : "Stop them",
    destructive: true,
  }),

  copyToPc: (text: string): Confirmation => ({
    title: "Copy this to the PC's clipboard?",
    description:
      "It replaces whatever is on the PC's clipboard now. Paste it there as usual.",
    quote: quoteOf(text),
    confirm: "Copy to PC",
    dontAsk: COPY_TO_PC,
  }),

  runScript: (
    script: string,
    folder: string,
    long: boolean,
    also?: { pre?: string; post?: string }
  ): Confirmation => ({
    title: `Run ${commandOf(script)} in ${folderName(folder)} on the PC?`,
    description:
      "It runs on the PC with this folder's own files." +
      (long
        ? " It looks like a server: it keeps going until you stop it."
        : " You can watch its output and stop it.") +
      (also && (also.pre || also.post)
        ? " " + alsoRuns({ id: script, ...also })
        : ""),
    details: [
      { label: "Folder", value: folder },
      ...(also?.pre ? [{ label: "pre" + script, value: also.pre }] : []),
      ...(also?.post ? [{ label: "post" + script, value: also.post }] : []),
    ],
    confirm: "Run",
  }),

  stopRun: (script: string): Confirmation => ({
    title: `Stop ${commandOf(script)}?`,
    description:
      "It and everything it started on the PC are stopped right now.",
    confirm: "Stop",
    destructive: true,
  }),

  removeDevice: (d: Device, isThisOne: boolean): Confirmation =>
    isThisOne
      ? {
          title: "Remove this device?",
          description:
            "It's signed out at once, and needs a new code to sign in again.",
          confirm: "Remove",
          destructive: true,
        }
      : {
          title: `Remove ${d.name}?`,
          description:
            "It's signed out straight away. Your other devices stay signed in.",
          confirm: "Remove",
          destructive: true,
        },
}

export const pairingWords = {
  signingIn: "Signing you in…",
  ticketUsed:
    "This code has been used or has run out. Make a new QR code on the PC, or on a device that is signed in, and scan it.",
  pipeInstructions:
    "To sign in this device, make a QR code on the PC, or on a device that is signed in (Settings, then Add a device). Then scan it with this device's camera.",
  tooMany: "Too many tries. Wait a few minutes, then scan a new QR code.",
  paused:
    "Pairing is paused for a while because of too many tries. Try again in 15 minutes.",
  unreachable: "Couldn't reach your PC. Check the connection, then try again.",
  unreachableTailscale:
    "Couldn't reach the hub. Check this device is on Tailscale, then try again.",
  codeWrong: "That code isn't right. Check the 6 digits and try again.",
  codeEnded:
    "That code has ended. Codes work once, for 10 minutes. Make a new one and type it here.",
  codeTooMany:
    "That code had too many wrong tries, so it stopped working. Make a new one and type it here.",
  codeRefused:
    "That code didn't work. Codes work once, for 10 minutes: make a new one and try again.",
  codeSix: "The code has 6 digits.",
  codeCardTitle: "Add a device",
  codeCardText: (origin: string) =>
    `On the new device, open ${origin} and type this code. It works once.`,
  codeCardEnded: "This code has ended. Make a new one.",
  codeCardUsed: "This code was used to add a device. Make a new one to add another.",
  codeCardTooMany:
    "This code had too many wrong tries, so it stopped working. Make a new one.",
  copyCode: "Copy code",
  codeCopied: "Code copied",
  codeCopyFailed: "Couldn't copy the code. Type it on the new device instead.",
  scan: "Scan this with your device's camera",
  worksOnce: "The code works once.",
  left: (countdown: string) => countdown + " left",
  copyLink: "Copy link",
  copied: "Link copied",
  copyFailed: "Couldn't copy the link. Press and hold it to copy.",
  makeNew: "Make a new one",
  ended: "This code has ended.",
  asking: "Making a code…",
  newDeviceTitle: "A new device was connected",
  pausedTitle: "Pairing paused",
  qrLabel: "QR code that signs in a new device",
  awayFromTailscale:
    "A device away from Tailscale can scan this code with its camera instead.",
}
