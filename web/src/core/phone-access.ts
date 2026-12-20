import { isTime as isClockTime } from "./format"
import type { Via } from "./pairing"

export type PipeStateName = "off" | "connecting" | "on" | "problem"

export type PipeState = {
  setUp: boolean
  on: boolean
  state: PipeStateName
  problem: string | null
  host: string | null
  phoneAddress: string | null
  cert: { expiresAt: number; renewAt: number; renewalFailed: boolean } | null
  watch: { checkedAt: number; ok: boolean; unknown: number; caaUncheckedSince: number | null; caaOneService: boolean; caaWrong?: boolean } | null
  warning: string | null
  addressNotChanged: string | null
  canTurnOn: boolean
  service: PipeService | null
  notice: string | null
  limitNotice: boolean
  pagesSeparate: boolean
}

export type ServiceKind = "plain" | "waiting" | "refused" | "renewal" | "mismatch" | "cert-refused"
const KINDS: ServiceKind[] = ["plain", "waiting", "refused", "renewal", "mismatch", "cert-refused"]

export type PipeService = {
  kind: ServiceKind
  relayOn: boolean
  askTimeInText: boolean
  waiting: boolean
  nextAskAt: number | null
  certEnd: number | null
  passEnd: number | null
  lastError: { code: string; at: number | null; text: string | null } | null
}

const STATES: PipeStateName[] = ["off", "connecting", "on", "problem"]
const isTime = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n)
const sentence = (s: unknown) => (typeof s === "string" && s.trim() ? s : null)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function parsePipe(m: any): PipeState | null {
  if (!m || typeof m !== "object" || !STATES.includes(m.state)) return null
  const cert =
    m.cert && isTime(m.cert.expiresAt)
      ? {
          expiresAt: m.cert.expiresAt,
          renewAt: isTime(m.cert.renewAt) ? m.cert.renewAt : 0,
          renewalFailed: m.cert.renewalFailed === true,
        }
      : null
  const watch =
    m.watch && isTime(m.watch.checkedAt)
      ? {
          checkedAt: m.watch.checkedAt,
          ok: m.watch.ok !== false,
          unknown: isTime(m.watch.unknown) ? m.watch.unknown : 0,
          caaUncheckedSince: isTime(m.watch.caaUncheckedSince) ? m.watch.caaUncheckedSince : null,
          caaOneService: m.watch.caaOneService === true,
          caaWrong: m.watch.caaWrong === true,
        }
      : null
  const sv = m.service && typeof m.service === "object" ? m.service : null
  const le = sv && sv.lastError && typeof sv.lastError.code === "string" && sv.lastError.code ? sv.lastError : null
  const service: PipeService | null = sv
    ? {
        kind: KINDS.includes(sv.kind) ? sv.kind : "plain",
        relayOn: sv.relayOn === true,
        askTimeInText: sv.askTimeInText === true,
        waiting: sv.waiting === true,
        nextAskAt: isTime(sv.nextAskAt) ? sv.nextAskAt : null,
        certEnd: isTime(sv.certEnd) ? sv.certEnd : null,
        passEnd: isTime(sv.passEnd) ? sv.passEnd : null,
        lastError: le ? { code: le.code, at: isTime(le.at) ? le.at : null, text: sentence(le.text) } : null,
      }
    : null
  return {
    setUp: m.setUp === true,
    on: m.on === true,
    state: m.state,
    problem: sentence(m.problem),
    host: typeof m.host === "string" && m.host ? m.host : null,
    phoneAddress:
      typeof m.phoneAddress === "string" && m.phoneAddress ? m.phoneAddress : null,
    cert,
    watch,
    warning: sentence(m.warning),
    addressNotChanged: sentence(m.addressNotChanged),
    canTurnOn: m.canTurnOn === true,
    service,
    notice: service ? sentence(m.notice) : null,
    limitNotice: service ? m.limitNotice === true : false,
    pagesSeparate: m.pagesSeparate === true,
  }
}

export type PipeTone = "off" | "working" | "good" | "bad"

export function stateView(p: PipeState): {
  tone: PipeTone
  word: string
  text: string
} {
  if (p.service) {
    if (p.service.waiting)
      return { tone: "working", word: "Waiting", text: p.problem ?? p.service.lastError?.text ?? phoneAccessWords.waitingText }
    if (renewalNotice(p))
      return p.service.relayOn
        ? stateView({ ...p, state: "on", service: null })
        : stateView({ ...p, setUp: true, problem: phoneAccessWords.relayDown, service: null })
    if (p.state === "problem") return stateView({ ...p, setUp: true, service: null })
  }
  if (!p.setUp)
    return {
      tone: "off",
      word: "Not set up",
      text:
        p.problem ??
        "Remote access isn’t set up on this PC. Run npm run pipe:setup on the PC.",
    }
  switch (p.state) {
    case "off":
      return {
        tone: "off",
        word: "Off",
        text: "Devices can’t reach this PC over the internet. Tailscale and this PC itself work as before.",
      }
    case "connecting":
      return {
        tone: "working",
        word: "Connecting",
        text: "This PC is connecting. It usually takes a few seconds.",
      }
    case "on":
      return {
        tone: "good",
        word: "On",
        text: "A device you have connected can reach this PC from anywhere.",
      }
    default:
      return {
        tone: "bad",
        word: "Problem",
        text:
          p.problem ??
          "This PC can’t keep Remote access running. It keeps trying.",
      }
  }
}

export const phoneAccessWords = {
  title: "Remote access",
  serviceMode: "Service mode: the Awaydesk (beta) service sets this PC up and keeps its certificate renewed by itself.",
  waitingText: "Remote access is being set up. This PC asks the Awaydesk (beta) service again by itself.",
  relayDown: "This PC isn’t connected to the relay right now. It keeps trying.",
  noticeTitle: "Please note",
  mismatchTitle: "The Awaydesk (beta) service named another domain than this Hub expects",
  certRefusedTitle: "This PC did not take a certificate the Awaydesk (beta) service sent",
  serviceNotReady: "Remote access can be turned on once this PC has finished setting up.",
  serviceConnectNeedsSetup: "A device can be connected once this PC has finished setting up.",
  addressLabel: "This PC’s address",
  addressNote: "The secret part is hidden here. Only a device you connect gets it.",
  connect: "Connect a device",
  connectNeedsOn: "Turn Remote access on to connect a device.",
  whatIsThis: "What is this?",
  switchLabel: "Remote access",
  switchDescription:
    "Lets a device you have connected reach this PC over the internet.",
  reset: "Reset address",
  resetDescription:
    "A new secret address. The old one stops working, every device is removed and has to be connected again, and a code that is still waiting stops working.",
  asking: "Asking this PC…",
  noAnswer: "The PC didn’t say how Remote access is. Try again.",
  renewalFailed:
    "The old certificate still works for some days, and the PC tries again every day.",
  watchFailed:
    "The last check of the public certificate logs failed. It tries again every few hours.",
  warningTitle: "A certificate was made for your address that this PC did not ask for",
  warningHelp:
    "Someone with control of the domain may be trying to pose as your PC. Turn Remote access off and tell whoever set it up.",
  problemTitle: "Remote access has a problem",
  firstTitle: "What Remote access is",
  firstTick: "I understand and would like to connect a device",
  firstButton: "Continue",
  close: "Close",
  pairedNote: "Show this code only to your own device.",
}

export function hostShown(host: string | null): string | null {
  if (!host) return null
  const dot = host.indexOf(".")
  if (dot < 0) return "••••••"
  const first = host.slice(0, dot)
  return /^[•·*.•]+$/.test(first) ? host : "••••••" + host.slice(dot)
}

export const addressShown = (p: PipeState | null) =>
  hostShown(p?.phoneAddress ?? p?.host ?? null)

export function renewalNotice(p: PipeState, now = Date.now()): string | null {
  return p.service?.kind === "renewal" && p.state === "problem" && p.cert != null && p.cert.expiresAt > now ? p.problem : null
}

export function notices(p: PipeState): string[] {
  if (!p.service) return []
  const out: string[] = []
  const add = (t: string | null) => {
    if (t && !out.includes(t)) out.push(t)
  }
  add(renewalNotice(p))
  add(p.notice)
  if (p.state === "off" && p.setUp && !p.service.waiting) add(p.problem)
  return out
}

export const modeLine = (p: PipeState) => (p.service ? phoneAccessWords.serviceMode : null)

export function canSwitchOn(p: PipeState | null, via: Via | null): boolean {
  return !!p && p.setUp && p.canTurnOn && via !== "pipe"
}

export function switchOnWhy(p: PipeState | null, via: Via | null): string | null {
  if (!p) return null
  if (p.service?.waiting) return phoneAccessWords.serviceNotReady
  if (!p.setUp)
    return "Remote access isn’t set up on this PC. Run npm run pipe:setup on the PC."
  if (via === "pipe" || !p.canTurnOn)
    return "Remote access can be turned on only at the PC or over Tailscale."
  return null
}

export const cutsThisPhoneOff = (via: Via | null) => via === "pipe"

export const canConnectPhone = (p: PipeState | null) =>
  !!p && p.setUp && p.on

export const connectNote = (p: PipeState | null) =>
  p?.service && !p.setUp ? phoneAccessWords.serviceConnectNeedsSetup : phoneAccessWords.connectNeedsOn

const dateText = (t: number) =>
  !isClockTime(t)
    ? ""
    : new Date(t).toLocaleDateString([], {
    day: "numeric",
    month: "long",
    year: "numeric",
  })

const ago = (t: number, now: number) => {
  const s = Math.max(0, Math.round((now - t) / 1000))
  if (s < 60) return "just now"
  if (s < 3600) return Math.round(s / 60) + " min ago"
  if (s < 172800) return Math.round(s / 3600) + " h ago"
  return Math.round(s / 86400) + " days ago"
}

export function retryLine(p: PipeState): string | null {
  const sv = p.service
  if (!sv || !sv.waiting || !isClockTime(sv.nextAskAt) || sv.askTimeInText) return null
  return "This PC asks the service again on " + dateTimeText(sv.nextAskAt) + "."
}

function serviceLines(p: PipeState, withRetry: boolean): string[] {
  const sv = p.service
  if (!sv) return []
  const lines: string[] = []
  const retry = withRetry ? retryLine(p) : null
  if (retry) lines.push(retry)
  const t = sv.lastError?.text
  if (t && t !== p.problem) lines.push("The service’s last answer: " + t)
  return lines
}

const dateTimeText = (t: number) =>
  new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })

export function smallPrint(p: PipeState, now = Date.now(), withRetry = true): string[] {
  const lines: string[] = serviceLines(p, withRetry)
  if (p.cert && isClockTime(p.cert.expiresAt)) lines.push("The certificate ends on " + dateText(p.cert.expiresAt) + ".")
  if (p.pagesSeparate) lines.push("Shared pages open under a separate domain.")
  if (p.watch && p.watch.ok && isClockTime(p.watch.checkedAt))
    lines.push("The public certificate logs were last checked " + ago(p.watch.checkedAt, now) + ".")
  else if (p.setUp && p.on && !p.watch)
    lines.push("The public certificate logs have not been checked yet.")
  if (p.watch && isClockTime(p.watch.caaUncheckedSince))
    lines.push("The certificate lock could not be checked since " + dateText(p.watch.caaUncheckedSince) + ".")
  else if (p.watch && p.watch.caaOneService)
    lines.push("The certificate lock was checked through one DNS service only; the other could not be reached.")
  return lines
}

const isMismatch = (p: PipeState) => p.service?.kind === "mismatch"

const isCertRefused = (p: PipeState) => p.service?.kind === "cert-refused"

export function warnings(p: PipeState, now = Date.now()): { title: string; text: string }[] {
  const out: { title: string; text: string }[] = []
  if (p.warning && isMismatch(p))
    out.push({ title: phoneAccessWords.mismatchTitle, text: p.warning })
  else if (p.warning && isCertRefused(p))
    out.push({ title: phoneAccessWords.certRefusedTitle, text: p.warning })
  else if (p.warning)
    out.push({ title: phoneAccessWords.warningTitle, text: p.warning + " " + phoneAccessWords.warningHelp })
  if (p.addressNotChanged) out.push({ title: "The address was not changed", text: p.addressNotChanged })
  if (p.cert?.renewalFailed && !(p.service && p.cert.expiresAt <= now))
    out.push({ title: "The certificate could not be renewed", text: phoneAccessWords.renewalFailed })
  if (p.watch && !p.watch.ok)
    out.push({ title: "The public certificate logs could not be checked", text: phoneAccessWords.watchFailed })
  return out
}

export type Verdict = { tone: "good" | "warn" | "bad"; title: string; text: string | null }

export const verdictWords = {
  safe: "Remote access is safe to use",
  safeRetrying:
    "The PC is sorting something out by itself. Technical details has more.",
  turnOff: "Turn Remote access off now",
  keepOff: "Keep Remote access off for now",
  keepOffText:
    "A certificate was made for your address that this PC did not ask for. Someone with control of the domain may be trying to pose as your PC. Tell whoever set it up before you turn it on again.",
  caa: "The domain’s certificate lock changed",
  caaText:
    "Run npm run pipe:setup on the PC to put it right. If you did not change it, check your DNS account.",
  addressTitle: "The address was not changed",
  look: "Remote access needs a look",
  lookText:
    "Something didn’t match what this PC expects. Technical details has more.",
  details: "Technical details",
}

const isCaa = (p: PipeState) => !!p.watch?.caaWrong && !(p.watch.unknown > 0)

export function verdict(p: PipeState, now = Date.now()): Verdict | null {
  if (p.warning && (isMismatch(p) || isCertRefused(p)))
    return { tone: "warn", title: verdictWords.look, text: verdictWords.lookText }
  if (p.warning && isCaa(p))
    return { tone: "warn", title: verdictWords.caa, text: verdictWords.caaText }
  if (p.warning && p.on)
    return { tone: "bad", title: verdictWords.turnOff, text: phoneAccessWords.warningHelp }
  if (p.warning)
    return { tone: "bad", title: verdictWords.keepOff, text: verdictWords.keepOffText }
  if (p.setUp && p.addressNotChanged)
    return { tone: "warn", title: verdictWords.addressTitle, text: p.addressNotChanged }
  if (!p.setUp || p.state !== "on") return null
  return {
    tone: "good",
    title: verdictWords.safe,
    text: warnings(p, now).length > 0 ? verdictWords.safeRetrying : null,
  }
}

export const whatItIs = {
  title: "What Remote access is",
  lead: "It connects your phone, tablet or laptop to your own PC. Nothing else.",
  points: [
    {
      bold: "Everything stays on your PC.",
      text: " Your chats, files and Claude logins never leave it. Claude runs on your PC, on the accounts you signed in to there.",
    },
    {
      bold: "Only your own devices get in.",
      text: " Only a device you have connected can sign in, and it can do only what you could do sitting at your PC.",
    },
    {
      bold: "We do not see your data.",
      text: " Everything between your device and your PC is encrypted from end to end, and the key never leaves your PC.",
    },
    {
      bold: "No sign-up, no account.",
      text: " We keep no names, email addresses or internet addresses. Our servers know your PC only as a random number, and see when it is connected and how much data passes.",
    },
    {
      bold: "You stay in control.",
      text: " Turn Remote access off, remove a device or reset your address at any time. \"Disable Awaydesk\" switches everything off, and can delete this PC's record on our servers at once.",
    },
    {
      bold: "Fair use.",
      text: " New slots are limited each week, and each PC may pass 2 GB a day. A PC used to harm others is switched off.",
    },
  ],
  notAnthropic: {
    bold: "Not made by Anthropic.",
    text: " An independent tool, not affiliated with or endorsed by Anthropic. It uses your own Claude subscription on your own PC, and your use of Claude stays under Anthropic's terms.",
  },
}

const KEY = "hub.phoneAccessUnderstood"

type Store = Pick<Storage, "getItem" | "setItem">
const here = (): Store | null => {
  try {
    return globalThis.localStorage ?? null
  } catch {
    return null
  }
}

export function understood(store: Store | null = here()): boolean {
  try {
    return store?.getItem(KEY) === "yes"
  } catch {
    return false
  }
}

export function rememberUnderstood(store: Store | null = here()) {
  try {
    store?.setItem(KEY, "yes")
  } catch {
  }
}

export const connectStep = (store?: Store | null): "explain" | "code" =>
  understood(store) ? "code" : "explain"
