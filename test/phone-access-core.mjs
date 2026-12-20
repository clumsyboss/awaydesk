import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import vm from 'node:vm'

const web = path.join(import.meta.dirname, '..', 'web')
const core = (f) => import(pathToFileURL(path.join(web, 'src', 'core', f)).href)
const A = await core('phone-access.ts')
const C = await core('confirmations.ts')
const PC = await core('pc.ts')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const NOW = Date.UTC(2026, 10, 22, 12, 0, 0)
const END = Math.floor(Date.now() / 86400e3) * 86400e3 + 85 * 86400e3
const RENEW = END - 31 * 86400e3
const message = (o = {}) => ({
  type: 'pipe', ok: true, setUp: true, on: true, state: 'on', problem: null,
  host: '••••••.pcid123.example.test:8443',
  cert: { expiresAt: END, renewAt: RENEW, renewalFailed: false },
  watch: { checkedAt: NOW - 3 * 3600e3, ok: true, unknown: 0 }, warning: null, canTurnOn: true, ...o,
})
const P = (o) => A.parsePipe(message(o))

console.log('core: reading the PC\'s message')
check('a good message becomes a state', P().state === 'on' && P().setUp === true && P().cert.expiresAt === END && P().watch.unknown === 0)
check('no state, or a made-up one, is not a state', A.parsePipe(null) === null && A.parsePipe({}) === null && A.parsePipe(message({ state: 'sideways' })) === null && A.parsePipe('on') === null)
check('odd parts are dropped, not trusted', P({ cert: { expiresAt: 'soon' }, watch: 7, problem: 5, host: 3, warning: '  ' }).cert === null &&
  P({ cert: { expiresAt: 'soon' }, watch: 7, problem: 5, host: 3, warning: '  ' }).watch === null && P({ problem: 5 }).problem === null && P({ host: 3 }).host === null && P({ warning: '  ' }).warning === null)
check('only a real true turns anything on', P({ on: 'yes', setUp: 1, canTurnOn: 'true' }).on === false && P({ on: 'yes', setUp: 1, canTurnOn: 'true' }).setUp === false && P({ canTurnOn: 'true' }).canTurnOn === false)

console.log('core: the state in plain words')
check('off', A.stateView(P({ on: false, state: 'off' })).word === 'Off' && A.stateView(P({ on: false, state: 'off' })).tone === 'off')
check('connecting', A.stateView(P({ state: 'connecting' })).word === 'Connecting' && A.stateView(P({ state: 'connecting' })).tone === 'working')
check('on', A.stateView(P()).word === 'On' && A.stateView(P()).tone === 'good')
check('a problem says the PC\'s own sentence', A.stateView(P({ state: 'problem', problem: 'The relay refused this PC: it is blocked.' })).text === 'The relay refused this PC: it is blocked.' &&
  A.stateView(P({ state: 'problem', problem: 'x' })).tone === 'bad' && A.stateView(P({ state: 'problem', problem: 'x' })).word === 'Problem')
check('a problem with no sentence still says something', A.stateView(P({ state: 'problem' })).text.length > 20)
check('not set up says to run the setup on the PC', /npm run pipe:setup/.test(A.stateView(P({ setUp: false, on: false, state: 'problem', problem: null, host: null })).text) &&
  A.stateView(P({ setUp: false, on: false, state: 'problem', problem: null })).word === 'Not set up')

console.log('core: service mode, every state of the table (the sentences come as they are)')
const SV = {
  ceiling: 'This week’s slots for new device connections are taken. Your PC will try again by itself on Nov 27, 2026, 9:00 AM. You don’t need to do anything.',
  busy: 'The Awaydesk (beta) service is busy or can’t be reached right now. Your PC will keep trying by itself.',
  queued: 'The Awaydesk (beta) service is getting this PC’s certificate. Your PC finishes setting up by itself; you don’t need to do anything.',
  inviteNeeded: 'Remote access needs an invite code for now. Enter the code you were given.',
  inviteBad: 'That invite code didn’t work. It may have been used already or have expired. Ask for a new one.',
  closed: 'New device connections are paused for now. Nothing on your PC was changed. Please try again later.',
  blocked: 'Remote access has been switched off for this PC by the service. If you think this is a mistake, write to abuse@example.test.',
  clock: 'Your PC’s clock is off by about 7 minutes. Set the right time, then try again.',
  bug: 'Remote access could not be set up (csr-bad)',
  renewal: 'Remote access works until Dec 1, 2026. The service that renews it can’t be reached right now; your PC keeps trying.',
  pass: 'The relay did not take this PC’s pass. Your PC tries again every hour by itself.',
  mismatch: 'The Awaydesk (beta) service named another domain or relay than the one built into this Hub, so this PC kept what it had. Do not use Remote access until this is explained.',
  limit: 'Today’s data allowance for Remote access is used up. It starts again at 2:00 AM.',
  notFull: 'Remote access isn’t fully set up. Run npm run pipe:setup on the PC.',
}
const ASK = NOW + 6 * 3600e3
const service = (o = {}) => ({ kind: 'plain', relayOn: true, waiting: false, nextAskAt: null, certEnd: END, passEnd: NOW + 3 * 86400e3, lastError: null, ...o })
const S = (o = {}, sv = {}) => A.parsePipe(message({ service: service(sv), notice: null, ...o }))
const bare = { setUp: false, host: null, cert: null, watch: null }
const waiting = (problem, o = {}, sv = {}) => S({ ...bare, state: 'problem', problem, ...o }, { kind: 'waiting', waiting: true, nextAskAt: ASK, certEnd: null, passEnd: null, ...sv })
const refused = (code, problem) => S({ ...bare, state: 'problem', problem }, { kind: 'refused', certEnd: null, passEnd: null, lastError: { code, at: NOW, text: problem } })
const view = (p) => A.stateView(p)
const allSentences = (p) => [view(p).text, ...A.notices(p), ...A.warnings(p).map((w) => w.text), ...A.smallPrint(p, NOW)].join('\n')

check('the service fields are read; own mode has none', S().service.waiting === false && S().service.certEnd === END && S({ notice: SV.limit }).notice === SV.limit && P().service === null && P().notice === null && P({ notice: SV.limit }).notice === null)
check('odd service fields are dropped, never trusted', S({ notice: 5 }).notice === null && A.parsePipe(message({ service: { waiting: 'yes', nextAskAt: 'soon', certEnd: '1', passEnd: null, lastError: { code: 5, text: 3 } } })).service.waiting === false &&
  A.parsePipe(message({ service: { lastError: { code: 'busy', at: 'x', text: '  ' } } })).service.lastError.text === null && A.parsePipe(message({ service: 'yes' })).service === null)
check('service mode says which mode it is; own mode says nothing of it', /Service mode/.test(A.modeLine(S())) && A.modeLine(P()) === null && A.notices(P()).length === 0)

check('on: as in own mode, no notice, no waiting line', view(S()).word === 'On' && view(S()).tone === 'good' && A.notices(S()).length === 0 && !/asks the service/.test(A.smallPrint(S(), NOW).join(' ')))
check('connecting and off: as in own mode', view(S({ state: 'connecting' })).word === 'Connecting' && view(S({ on: false, state: 'off' })).word === 'Off' && view(S({ on: false, state: 'off' })).tone === 'off')
check('the certificate end shows as for own mode; the pass end is not shown (own mode shows none)', A.smallPrint(S(), NOW).some((l) => /The certificate ends on/.test(l)) && !/pass/i.test(A.smallPrint(S(), NOW).join(' ')))

for (const [name, sentence] of [['places taken', SV.ceiling], ['busy or down', SV.busy], ['queued', SV.queued]]) {
  const own = name === 'places taken'
  const p = waiting(sentence, {}, { askTimeInText: own })
  const v = view(p)
  check('waiting, ' + name + ': calm "Waiting" with the sentence as it came, not the red problem', v.word === 'Waiting' && v.tone === 'working' && v.text === sentence)
  check('waiting, ' + name + ': ' + (own ? 'the sentence carries the time, so no second line' : 'says when the PC asks again') + '; no notice, no warning, no certificate line', (own ? A.smallPrint(p, NOW).length === 0 : A.smallPrint(p, NOW).length === 1 && /^This PC asks the service again on .+\./.test(A.smallPrint(p, NOW)[0])) &&
    A.notices(p).length === 0 && A.warnings(p).length === 0 && A.modeLine(p) !== null)
}
const wOff = waiting(SV.busy, { on: false, state: 'off' })
check('the line "asks the service again" goes only when the PC says the sentence carries the time; the time stays in the PC’s sentence', A.smallPrint(waiting(SV.ceiling, {}, { askTimeInText: true }), NOW).length === 0 && A.smallPrint(waiting(SV.ceiling), NOW).length === 1 && S({}, { askTimeInText: true }).service.askTimeInText === true && S({}, { askTimeInText: 'yes' }).service.askTimeInText === false && view(waiting(SV.ceiling, {}, { askTimeInText: true })).text === SV.ceiling)
check('waiting while Remote access is off: still shown as waiting, with the reason the switch cannot go on, and no QR', view(wOff).word === 'Waiting' && view(wOff).text === SV.busy && A.switchOnWhy(wOff, 'local') === A.phoneAccessWords.serviceNotReady && !A.canSwitchOn(wOff, 'local') && !A.canConnectPhone(wOff))
check('waiting with no sentence still says something calm, and with no next ask says no time', view(waiting(null)).word === 'Waiting' && view(waiting(null)).text.length > 20 && A.smallPrint(waiting(null, {}, { nextAskAt: null }), NOW).length === 0)
check('waiting: Connect a phone is dead and says to wait for the setup, not to turn Remote access on', A.connectNote(waiting(SV.busy)) === A.phoneAccessWords.serviceConnectNeedsSetup && A.connectNote(refused('blocked', SV.blocked)) === A.phoneAccessWords.serviceConnectNeedsSetup && A.connectNote(S()) === A.phoneAccessWords.connectNeedsOn && A.connectNote(P()) === A.phoneAccessWords.connectNeedsOn)
check('a waiting registration is not "Not set up" and not "Problem"', view(waiting(SV.queued)).word !== 'Not set up' && view(waiting(SV.queued)).word !== 'Problem')

for (const [name, code, sentence] of [['invite needed', 'invite-needed', SV.inviteNeeded], ['invite bad', 'invite-bad', SV.inviteBad], ['closed', 'closed', SV.closed], ['blocked', 'blocked', SV.blocked], ['clock', 'clock', SV.clock], ['bug code', 'csr-bad', SV.bug]]) {
  const p = refused(code, sentence)
  check(name + ': red Problem (not "Not set up") with the sentence as it came, said once, no waiting line', view(p).word === 'Problem' && view(p).tone === 'bad' && view(p).text === sentence &&
    allSentences(p).split(sentence).length === 2 && A.smallPrint(p, NOW).length === 0)
}
check('the certificate refused by the PC: the sentence it gave, as a problem', view(refused('cert-bad', SV.notFull)).text === SV.notFull && view(refused('cert-bad', SV.notFull)).word === 'Problem')
const passP = S({ state: 'problem', problem: SV.pass })
check('pass refused twice: red Problem with its sentence, no notice (Remote access does not work)', view(passP).word === 'Problem' && view(passP).text === SV.pass && A.notices(passP).length === 0)
const overBlock = S({ state: 'problem', problem: SV.blocked }, { lastError: { code: 'busy', at: NOW, text: SV.busy } })
check('when the relay sentence covers the service last answer, both are said', view(overBlock).text === SV.blocked && A.smallPrint(overBlock, NOW).some((l) => l.includes(SV.busy)))

const ren = S({ state: 'problem', problem: SV.renewal }, { kind: 'renewal', lastError: { code: 'busy', at: NOW, text: SV.renewal } })
check('renewal: the state stays On (not red), the sentence as it came is a notice', view(ren).word === 'On' && view(ren).tone === 'good' && A.notices(ren).length === 1 && A.notices(ren)[0] === SV.renewal && allSentences(ren).split(SV.renewal).length === 2)
check('renewal: same for each answer that can wait at renewal', ['ceiling', 'ca-down', 'busy', 'order-failed', 'unreachable', 'rate', 'bad-answer', 'replay'].every((c) => view(S({ state: 'problem', problem: SV.renewal }, { kind: 'renewal', lastError: { code: c, at: NOW, text: SV.renewal } })).word === 'On'))
check('a refusal at renewal (a final one) is still a red problem, not a notice', view(S({ state: 'problem', problem: SV.clock }, { kind: 'refused', lastError: { code: 'clock', at: NOW, text: SV.clock } })).word === 'Problem')
check('renewal sentence but the state is something else (no certificate, or a different sentence): not turned into a notice', view(S({ ...bare, state: 'problem', problem: SV.renewal }, { certEnd: null, lastError: { code: 'busy', at: NOW, text: SV.renewal } })).word === 'Problem' &&
  view(S({ state: 'problem', problem: 'The relay refused this PC: it is blocked.' }, { lastError: { code: 'busy', at: NOW, text: SV.renewal } })).word === 'Problem')
const lim = S({ notice: SV.limit })
check('data allowance: the state is unchanged (On), the sentence as it came is a notice', view(lim).word === 'On' && A.notices(lim)[0] === SV.limit && A.notices(lim).length === 1)
const DAY = SV.limit
const marked = S({ notice: SV.limit, limitNotice: true })
check('the PC marks the day\'s allowance, and the screen shows the PC\'s own sentence with its time, once; no "tomorrow" sentence', A.notices(marked).join('|') === SV.limit && SV.limit.includes('2:00 AM') && A.DATA_ALLOWANCE === undefined &&
  !A.notices(marked).some((t) => /tomorrow/.test(t)) && view(marked).word === 'On')
check('without the mark the PC\'s sentence comes as it came; the mark with no sentence says nothing; the mark is read only when it is true', A.notices(S({ notice: SV.limit }))[0] === SV.limit && A.notices(S({ notice: null, limitNotice: true })).length === 0 &&
  S({ notice: SV.limit, limitNotice: 'yes' }).limitNotice === false && S({ notice: SV.limit, limitNotice: true }).limitNotice === true && A.parsePipe(message({ notice: SV.limit, limitNotice: true })).limitNotice === false)
check('the allowance and the renewal sentence together: both, each once', A.notices(S({ state: 'problem', problem: SV.renewal, notice: SV.limit, limitNotice: true }, { kind: 'renewal', lastError: { code: 'busy', at: NOW, text: SV.renewal } })).join('|') === SV.renewal + '|' + DAY)
check('data allowance while connecting and while off: the notice still shows, the state is unchanged', A.notices(S({ state: 'connecting', notice: SV.limit }))[0] === SV.limit && view(S({ state: 'connecting', notice: SV.limit })).word === 'Connecting' && A.notices(S({ on: false, state: 'off', notice: SV.limit }))[0] === SV.limit)
check('renewal and data allowance together: both notices, each once', A.notices(S({ state: 'problem', problem: SV.renewal, notice: SV.limit }, { kind: 'renewal', lastError: { code: 'busy', at: NOW, text: SV.renewal } })).join('|') === SV.renewal + '|' + SV.limit)
check('a sentence the PC keeps while Remote access is off is shown as a notice', A.notices(S({ on: false, state: 'off', problem: SV.renewal }))[0] === SV.renewal && A.notices(S({ on: false, state: 'off' })).length === 0)

const downRen = S({ state: 'problem', problem: SV.renewal }, { kind: 'renewal', relayOn: false, lastError: { code: 'busy', at: NOW, text: SV.renewal } })
check('renewal while the PC is not signed in to the relay: not On; the red Problem says the PC is not connected to the relay, and the renewal sentence is a notice', view(downRen).word === 'Problem' && view(downRen).tone === 'bad' && view(downRen).text === A.phoneAccessWords.relayDown && A.notices(downRen).join('|') === SV.renewal && allSentences(downRen).split(SV.renewal).length === 2)
const endedRen = S({ state: 'problem', problem: SV.renewal, cert: { expiresAt: Date.now() - 86400e3, renewAt: NOW - 30 * 86400e3, renewalFailed: true } }, { kind: 'renewal', lastError: { code: 'busy', at: NOW, text: SV.renewal } })
check('a certificate past its end, even said with the kind renewal and the relay signed in: the red Problem, never On, no calm notice', view(endedRen).word === 'Problem' && view(endedRen).tone === 'bad' && A.notices(endedRen).length === 0)
const endedSvc = S({ state: 'problem', problem: 'Remote access stopped on Nov 21, 2026 because its certificate ran out. Your PC keeps trying to renew it.', cert: { expiresAt: Date.now() - 86400e3, renewAt: NOW - 30 * 86400e3, renewalFailed: true } }, { lastError: { code: 'busy', at: NOW, text: null } })
check('service mode, the certificate ended: no "the old certificate still works" warning; own mode keeps its warning as it was', !A.warnings(endedSvc).some((w) => w.text === A.phoneAccessWords.renewalFailed) && A.warnings(P({ cert: { expiresAt: Date.now() - 86400e3, renewAt: NOW, renewalFailed: true } })).some((w) => w.text === A.phoneAccessWords.renewalFailed))
check('relayOn is read as a fact only when it is true', S({}, { relayOn: true }).service.relayOn === true && S({}, { relayOn: 'yes' }).service.relayOn === false && A.parsePipe(message({ service: {} })).service.relayOn === false)
check('no guessing from words: the renewal sentence with a waiting code, without the kind "renewal", is a red problem, not a notice', view(S({ state: 'problem', problem: SV.renewal }, { lastError: { code: 'busy', at: NOW, text: SV.renewal } })).word === 'Problem' && A.notices(S({ state: 'problem', problem: SV.renewal }, { lastError: { code: 'busy', at: NOW, text: SV.renewal } })).length === 0)
check('an unknown kind is read as plain; each known kind is kept', S({}, { kind: 'odd' }).service.kind === 'plain' && ['plain', 'waiting', 'refused', 'renewal', 'mismatch', 'cert-refused'].every((k) => S({}, { kind: k }).service.kind === k) && A.parsePipe(message({ service: {} })).service.kind === 'plain')

const mis = S({ warning: SV.mismatch }, { kind: 'mismatch', lastError: { code: 'info-mismatch', at: NOW, text: null } })
check('another domain: its own title, the sentence as it came, none of the "certificate this PC did not ask for" wording', A.warnings(mis).length === 1 && A.warnings(mis)[0].title === A.phoneAccessWords.mismatchTitle && A.warnings(mis)[0].text === SV.mismatch)
check('another domain: the state stays what the PC says; found by the PC’s kind, nothing else', view(mis).word === 'On' && A.warnings(S({ warning: SV.mismatch }, { kind: 'mismatch' }))[0].title === A.phoneAccessWords.mismatchTitle)
check('no guessing from words: the same sentence or code without the kind "mismatch" is the certificate warning', A.warnings(S({ warning: SV.mismatch }))[0].title === A.phoneAccessWords.warningTitle && A.warnings(S({ warning: SV.mismatch }, { lastError: { code: 'info-mismatch', at: NOW, text: null } }))[0].title === A.phoneAccessWords.warningTitle)
check('own mode: the same sentence keeps the old title and help; a service-mode certificate warning keeps it too',
  A.warnings(P({ warning: SV.mismatch }))[0].title === A.phoneAccessWords.warningTitle && /Turn Remote access off/.test(A.warnings(P({ warning: SV.mismatch }))[0].text) &&
  A.warnings(S({ warning: 'A certificate for this PC’s address appeared in the public logs that this PC did not ask for.' }))[0].title === A.phoneAccessWords.warningTitle)

const REFUSED = 'The Awaydesk (beta) service sent a certificate this PC could not check, so this PC did not take it. Remote access keeps working until Dec 1, 2026 with the certificate it has.'
const cr = S({ warning: REFUSED }, { kind: 'cert-refused', lastError: { code: 'cert-bad', at: NOW, text: null } })
check('a refused certificate: a warning in the warning place, its own title, the sentence as it came, none of the "did not ask for" wording', A.warnings(cr).length === 1 && A.warnings(cr)[0].title === A.phoneAccessWords.certRefusedTitle && A.warnings(cr)[0].text === REFUSED && !/did not ask for|Turn Remote access off/.test(JSON.stringify(A.warnings(cr))))
check('a refused certificate: the state stays what the PC says, and it is no notice', view(cr).word === 'On' && A.notices(cr).length === 0)
check('a refused certificate: found by the PC’s kind, nothing else (the same code or sentence without the kind is the certificate warning)', S({ warning: REFUSED }, { kind: 'cert-refused' }).service.kind === 'cert-refused' && A.warnings(S({ warning: REFUSED }, { lastError: { code: 'cert-bad', at: NOW, text: null } }))[0].title === A.phoneAccessWords.warningTitle)

const ownProblem = P({ setUp: false, on: false, state: 'problem', problem: 'x' })
check('own mode: every view is what it was (Not set up for a PC not set up; no mode line, no notice, no waiting)', view(ownProblem).word === 'Not set up' && A.modeLine(ownProblem) === null && A.notices(ownProblem).length === 0 &&
  JSON.stringify(A.smallPrint(P(), NOW)) === JSON.stringify(['The certificate ends on ' + new Date(END).toLocaleDateString([], { day: 'numeric', month: 'long', year: 'numeric' }) + '.', 'The public certificate logs were last checked 3 h ago.']) &&
  A.switchOnWhy(P({ setUp: false }), 'local') === 'Remote access isn’t set up on this PC. Run npm run pipe:setup on the PC.')
check('no em dashes in the new words', !Object.values(A.phoneAccessWords).some((t) => String(t).includes('\u2014')))

console.log('core: the address with its secret part dotted out')
check('an already masked address stays as it is', A.hostShown('••••••.pcid123.example.test:8443') === '••••••.pcid123.example.test:8443')
check('a real label is dotted out, the rest kept (port too)', A.hostShown('vubxyz23.pcid123.example.test:8443') === '••••••.pcid123.example.test:8443' && A.hostShown('abc.pc.example') === '••••••.pc.example')
check('the label never shows, whatever its length', !A.hostShown('secretlabel9.pcid.example.test').includes('secret') && A.hostShown('a.pcid.example.test').startsWith('••••••.'))
check('no address, or one with no dot', A.hostShown(null) === null && A.hostShown('') === null && A.hostShown('localhost') === '••••••')

console.log('core: who may switch it on, who is warned about switching off, who may connect a device')
check('at the PC or over Tailscale, when set up', A.canSwitchOn(P({ on: false, state: 'off' }), 'local') && A.canSwitchOn(P({ on: false, state: 'off' }), 'tailnet') && A.canSwitchOn(P({ on: false, state: 'off' }), null))
check('never over the pipe', !A.canSwitchOn(P({ on: false, state: 'off' }), 'pipe') && !A.canSwitchOn(P({ canTurnOn: false }), 'local'))
check('not when it is not set up, and not before the PC has said', !A.canSwitchOn(P({ setUp: false }), 'local') && !A.canSwitchOn(null, 'local'))
check('the reason is a sentence the PC would give', A.switchOnWhy(P(), 'pipe') === 'Remote access can be turned on only at the PC or over Tailscale.' &&
  A.switchOnWhy(P({ setUp: false }), 'local') === 'Remote access isn’t set up on this PC. Run npm run pipe:setup on the PC.' && A.switchOnWhy(P(), 'local') === null)
check('only a phone on the pipe is warned that it cuts itself off', A.cutsThisPhoneOff('pipe') && !A.cutsThisPhoneOff('local') && !A.cutsThisPhoneOff('tailnet') && !A.cutsThisPhoneOff(null))
check('a phone can be connected when set up and on, not when off or not set up', A.canConnectPhone(P()) && A.canConnectPhone(P({ state: 'connecting' })) &&
  !A.canConnectPhone(P({ on: false, state: 'off' })) && !A.canConnectPhone(P({ setUp: false })) && !A.canConnectPhone(null))
const off = C.confirmations.phoneAccess(false, true)
check('switching off over the pipe says this device loses its connection', /this device loses its connection/.test(off.description) && off.destructive === true)
check('switching off elsewhere does not say it', !/this device loses/.test(C.confirmations.phoneAccess(false, false).description) && C.confirmations.phoneAccess(true).title === 'Turn Remote access on?')
const reset = C.confirmations.resetPhoneAddress()
check('reset says every device is removed and has to be connected again', /Every device is removed and has to be connected again/.test(reset.description) && /a code that is still waiting stops working/.test(reset.description) && reset.confirm === 'Reset address' && reset.destructive === true)
check('the feature is called Remote access, in every word of these', [off, reset, C.confirmations.phoneAccess(true)].every((c) => !/pipe|tunnel/i.test(c.title + c.description)))
check('no em dashes in any new sentence', ![off.description, reset.description, C.confirmations.phoneAccess(true).description, JSON.stringify(A.phoneAccessWords), JSON.stringify(A.whatItIs)].some((t) => t.includes('2014')))

console.log('core: the address with its port (the new phoneAddress field)')
check('phoneAddress is read as sent, null when missing or odd', P({ phoneAddress: '••••••.pcid123.example.test:8443' }).phoneAddress === '••••••.pcid123.example.test:8443' && P().phoneAddress === null && P({ phoneAddress: 5 }).phoneAddress === null && P({ phoneAddress: '' }).phoneAddress === null)
check('the section shows it with its port, the secret part dotted out', A.addressShown(P({ phoneAddress: '••••••.pcid123.example.test:8443' })) === '••••••.pcid123.example.test:8443')
check('and without a port when the PC sends none (relay on 443)', A.addressShown(P({ phoneAddress: '••••••.pcid123.example.test', host: '••••••.pcid123.example.test' })) === '••••••.pcid123.example.test')
check('a label sent unmasked is dotted out, the port kept', A.addressShown(P({ phoneAddress: 'vubxyz23.pcid123.example.test:8443' })) === '••••••.pcid123.example.test:8443')
check('an older PC (no phoneAddress) shows the old field; nothing at all shows nothing', A.addressShown(P({ host: '••••••.pcid123.example.test:8443' })) === '••••••.pcid123.example.test:8443' && A.addressShown(P({ host: null })) === null && A.addressShown(null) === null)

console.log('core: the switches over Remote access (This PC)')
check('over the pipe a switch that is off cannot be turned on, and the sentence says where', PC.canTurnOnHere('pipe') === false && PC.pcOnWhy(false, 'pipe') === PC.PIPE_OFF_ONLY && /at the PC or over Tailscale/.test(PC.PIPE_OFF_ONLY))
check('a switch that is on can always be turned off (no sentence)', PC.pcOnWhy(true, 'pipe') === null && PC.pcOnWhy(true, 'local') === null)
{
  const U = PC.clipboardUsable
  const on = { clipboard: true, clipboardPipe: false }
  const both = { clipboard: true, clipboardPipe: true }
  check('the clipboard through Remote access with its own switch off: not usable, as if the clipboard were off', U(on, 'pipe') === false && U({ clipboard: false, clipboardPipe: false }, 'pipe') === false)
  check('the clipboard through Remote access with both switches on: usable', U(both, 'pipe') === true)
  check('at the PC and over Tailscale only the clipboard switch counts', U(on, 'local') && U(on, 'tailnet') && U(on, null) && !U({ clipboard: false, clipboardPipe: true }, 'local') && !U(null, 'local') && !U(undefined, 'pipe'))
}
check('at the PC and over Tailscale nothing changes',PC.canTurnOnHere('local') && PC.canTurnOnHere('tailnet') && PC.canTurnOnHere(null) && PC.pcOnWhy(false, 'local') === null && PC.pcOnWhy(false, 'tailnet') === null && PC.pcOnWhy(false, null) === null)
check('the clipboard over Remote access has its own title and confirmations', PC.PC_TITLES.clipboardPipe === 'Clipboard over Remote access' && C.confirmations.pcAccess('clipboardPipe', true).title === 'Turn on Clipboard over Remote access?' && C.confirmations.pcAccess('clipboardPipe', false).title === 'Turn off Clipboard over Remote access?')
check('turning it on says who can then read the clipboard, and from where', /comes through Remote access, from anywhere on the internet, can read what you last copied/.test(C.confirmations.pcAccess('clipboardPipe', true).description))
check('turning the clipboard off says the one over Remote access goes off too; turning it on says that one is separate', /goes off with it/.test(C.confirmations.pcAccess('clipboard', false).description) && /until you also turn on Clipboard over Remote access/.test(C.confirmations.pcAccess('clipboard', true).description))
check('the other two switches say what they said before', /can't look at the PC's screen/.test(C.confirmations.pcAccess('screen', false).description) && /can't run project scripts/.test(C.confirmations.pcAccess('actions', false).description))
check('no em dashes in the new sentences', ![PC.PIPE_OFF_ONLY, ...['clipboard', 'clipboardPipe'].flatMap((k) => [true, false].map((on) => C.confirmations.pcAccess(k, on).description))].some((t) => t.includes('—')))

console.log('core: the small print and the warnings')
const small = A.smallPrint(P(), NOW)
check('says when the certificate ends and when the logs were last checked', small.length === 2 && small[0].includes(String(new Date(END).getFullYear())) && /last checked 3 h ago/.test(small[1]), small.join(' | '))
check('a PC that has not checked yet says so', A.smallPrint(P({ watch: null }), NOW).some((l) => /not been checked yet/.test(l)))
check('no certificate, no line about it', A.smallPrint(P({ cert: null, on: false, state: 'off', watch: null }), NOW).length === 0)
const unchecked = A.smallPrint(P({ watch: { checkedAt: NOW, ok: true, unknown: 0, caaUncheckedSince: Date.UTC(2026, 10, 20, 9) } }), NOW)
check('CAA lookups failing for a day: a plain line saying since when', unchecked.length === 3 && /^The certificate lock could not be checked since .*20.*2026\.$/.test(unchecked[2]) && !unchecked[2].includes('—'), unchecked.join(' | '))
const oneSvc = A.smallPrint(P({ watch: { checkedAt: NOW, ok: true, unknown: 0, caaUncheckedSince: null, caaOneService: true } }), NOW)
check('CAA checked through one DNS service: a plain line saying so', oneSvc.length === 3 && oneSvc[2] === 'The certificate lock was checked through one DNS service only; the other could not be reached.', oneSvc.join(' | '))
check('... no such line without the field, or when it is odd', P().watch.caaOneService === false && A.smallPrint(P({ watch: { checkedAt: NOW, ok: true, unknown: 0, caaOneService: 'yes' } }), NOW).length === 2)
check('... no such line while they work, or when the field is odd', P().watch.caaUncheckedSince === null && A.smallPrint(P({ watch: { checkedAt: NOW, ok: true, unknown: 0, caaUncheckedSince: 'x' } }), NOW).length === 2)
check('nothing wrong, no warnings', A.warnings(P()).length === 0)
const back = A.warnings(P({ addressNotChanged: 'The address could not be changed; the previous address is still in use. Reset it again.' }))
check('an address change that was refused and went back: a lasting warning in plain words', back.length === 1 && back[0].title === 'The address was not changed' && back[0].text === 'The address could not be changed; the previous address is still in use. Reset it again.' && !back[0].text.includes('—'), JSON.stringify(back))
check('... none without the field, or when it is odd', P().addressNotChanged === null && A.warnings(P({ addressNotChanged: 5 })).length === 0)
const w = A.warnings(P({ warning: 'A certificate for your address, serial 4F, was not asked for by this PC.', cert: { expiresAt: NOW, renewAt: NOW, renewalFailed: true }, watch: { checkedAt: NOW, ok: false, unknown: 0 } }))
check('the PC\'s warning is shown with what to do, a failed renewal and a failed check each have a warning', w.length === 3 &&
  w[0].title === 'A certificate was made for your address that this PC did not ask for' && w[0].text.includes('serial 4F') && /Turn Remote access off/.test(w[0].text) &&
  w[1].title === 'The certificate could not be renewed' && /still works for some days/.test(w[1].text) && /public certificate logs/.test(w[2].title))

console.log('core: the approved text')
const wordsOf = (parts) => parts.join(' ').split(/\s+/).filter(Boolean)
const firstDiff = (x, y) => { for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) return 'word ' + (i + 1) + ': "' + x[i] + '" against "' + y[i] + '"'; return '' }
const readText = (...p) => fs.readFileSync(path.join(import.meta.dirname, '..', ...p), 'utf8')
const popup = JSON.parse(readText('extension', 'media', 'first-time-text.json'))
const popupWords = wordsOf([popup.title, popup.lead, ...popup.points.map((p) => p.bold + p.text), popup.notAnthropic.bold + popup.notAnthropic.text, popup.tick, popup.button])
const webWords = wordsOf([A.whatItIs.title, A.whatItIs.lead, ...A.whatItIs.points.map((p) => p.bold + p.text), A.whatItIs.notAnthropic.bold + A.whatItIs.notAnthropic.text, A.phoneAccessWords.firstTick, A.phoneAccessWords.firstButton])
const docBody = readText('docs', 'phone-access-text.md').split(/^## /m)[1] || ''
const docWords = wordsOf([docBody.replace(/\*\*/g, '').replace(/^- /gm, '').replace(/^---$/gm, '').replace(/^\[ \] /gm, '').replace(/^\[(.*)\]$/gm, '$1')])
check('the pop-up\'s text has its six points, the "Not made by Anthropic" point, a tick and a button', popup.points.length === 6 && popup.notAnthropic.bold.length > 0 && popup.tick.length > 0 && popup.button.length > 0)
check('the web app\'s first-time text is the pop-up\'s, word for word (title, lead, points, "Not made by Anthropic", tick, button)', webWords.join(' ') === popupWords.join(' '), firstDiff(webWords, popupWords))
check('the document docs/phone-access-text.md is the pop-up\'s text, word for word', docWords.join(' ') === popupWords.join(' '), firstDiff(docWords, popupWords))
check('the web app shows the six points in the pop-up\'s order, with the same bold beginnings', A.whatItIs.points.length === 6 && A.whatItIs.points.every((p, i) => p.bold === popup.points[i].bold) && A.whatItIs.notAnthropic.bold === popup.notAnthropic.bold)
check('the web app\'s tick box and button words are the pop-up\'s', A.phoneAccessWords.firstTick === popup.tick && A.phoneAccessWords.firstButton === popup.button && A.phoneAccessWords.whatIsThis === 'What is this?' && A.phoneAccessWords.connect === 'Connect a device')

console.log('core: the first-time rule')
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m } }
const s = memory()
check('the first time shows the text', A.understood(s) === false && A.connectStep(s) === 'explain')
A.rememberUnderstood(s)
check('after the tick the code comes straight away', A.understood(s) === true && A.connectStep(s) === 'code')
check('only this device\'s storage holds it, and only a yes', s.m.size === 1 && [...s.m.values()][0] === 'yes' && A.understood({ getItem: () => 'true', setItem() {} }) === false)
const broken = { getItem() { throw new Error('storage off') }, setItem() { throw new Error('storage off') } }
check('storage turned off is read and written without breaking: the text shows every time', A.understood(broken) === false && A.connectStep(broken) === 'explain' && (A.rememberUnderstood(broken), true))
check('no storage at all counts as not yet', A.understood(null) === false && (A.rememberUnderstood(null), true))

console.log('core: the service worker\'s page for when the PC can\'t be reached')
const listeners = {}
const real = { ok: 1 }
const scope = { fetchCalls: [], fetchWith: null }
const sandbox = {
  self: { addEventListener: (type, fn) => { listeners[type] = fn }, registration: {}, clients: {}, skipWaiting() {}, location: { origin: 'https://pc.test' } },
  Response, URL, TextEncoder, btoa, crypto, clearTimeout, setTimeout,
  fetch: (req) => { scope.fetchCalls.push(req); return scope.fetchWith(req) },
}
vm.runInNewContext(fs.readFileSync(path.join(web, 'public', 'sw.js'), 'utf8'), sandbox)
const ask = async (request, how) => {
  scope.fetchCalls = []; scope.fetchWith = how
  let answered
  let touched = false
  listeners.fetch({ request, respondWith: (p) => { touched = true; answered = p } })
  return { touched, response: touched ? await answered : null }
}
const nav = (o = {}) => ({ mode: 'navigate', method: 'GET', url: 'https://pc.test/chat/abc?x=1', ...o })
const down = () => Promise.reject(new TypeError('Failed to fetch'))
let r = await ask(nav(), down)
const body = r.response ? await r.response.text() : ''
check('a page load that fails gets the page: "Can\'t reach your PC. It may be off, asleep or offline." with Try again', r.touched && r.response.status === 503 &&
  body.includes("Can't reach your PC") && body.includes('It may be off, asleep or offline.') && body.includes('Try again'))
for (const p of ['//evil.example/x', '///evil.example/x', '/%2F/evil.example']) {
  const t = await (await ask(nav({ url: 'https://pc.test' + p }), down)).response.text()
  const href = /id="again" href="([^"]*)"/.exec(t)[1]
  check('"Try again" for ' + p + ' stays on this site (' + href + ')', href.startsWith('/') && !href.startsWith('//') && new URL(href, 'https://pc.test/').origin === 'https://pc.test')
}
const csp = r.response ? r.response.headers.get('content-security-policy') : ''
check('it has its own strict policy (no inline allowance but its own hashes) and is never kept', /default-src 'none'/.test(csp) && /style-src 'sha256-[A-Za-z0-9+/=]+'/.test(csp) && /script-src 'sha256-[A-Za-z0-9+/=]+'/.test(csp) &&
  !/unsafe-inline|unsafe-eval/.test(csp) && r.response.headers.get('cache-control') === 'no-store')
const sha = async (t) => "'sha256-" + Buffer.from(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(t))).toString('base64') + "'"
const between = (tag) => body.split('<' + tag + '>')[1].split('</' + tag + '>')[0]
const styleHash = await sha(between('style'))
const scriptHash = await sha(between('script'))
check("the hashes match the page's own style and script", csp.includes(styleHash) && csp.includes(scriptHash))
check('it asks the network first, with the very request (no copy of the app is kept)', scope.fetchCalls.length === 1)
r = await ask(nav(), () => Promise.resolve({ status: 200, tag: real }))
check('a working PC: the PC\'s own answer, untouched', r.touched && r.response.tag === real)
r = await ask(nav(), () => Promise.resolve({ status: 404, tag: real }))
check('a 404 or a 500 from the PC is the PC\'s own and passes on', r.response.tag === real && (await ask(nav(), () => Promise.resolve({ status: 500, tag: real }))).response.tag === real)
check('the relay\'s gateway errors (502, 503, 504) show the page', (await Promise.all([502, 503, 504].map(async (st) => (await ask(nav(), () => Promise.resolve({ status: st }))).response))).every((x) => x instanceof Response && x.status === 503))
r = await ask(nav({ mode: 'cors' }), down)
check('a request that is not a page load is not touched', r.touched === false && scope.fetchCalls.length === 0)
check('nor images, scripts, the socket, or a form posted', (await Promise.all([{ mode: 'no-cors' }, { mode: 'same-origin' }, { mode: 'websocket' }, { mode: 'navigate', method: 'POST' }].map((o) => ask(nav(o), down)))).every((x) => x.touched === false))
const odd = await ask(nav({ url: 'https://pc.test/a"><script>alert(1)</script>' }), down)
check('an address with odd characters cannot break the page', !(await odd.response.text()).includes('<script>alert'))
const hang = await Promise.race([ask(nav(), () => new Promise(() => {})), new Promise((res) => setTimeout(() => res('still waiting'), 300))])
check('a PC that never answers is waited for (25 s), not cut off at once', hang === 'still waiting')
check('the service worker still has its notification handlers', typeof listeners.push === 'function' && typeof listeners.notificationclick === 'function' && typeof listeners.install === 'function')

console.log('core: the second domain for shared pages (pagesSeparate)')
const SEPARATE = 'Shared pages open under a separate domain.'
check('pagesSeparate is read only when it is true', P({ pagesSeparate: true }).pagesSeparate === true && P().pagesSeparate === false && P({ pagesSeparate: 'yes' }).pagesSeparate === false && P({ pagesSeparate: 1 }).pagesSeparate === false)
check('on: the small print says so, once; off (or an older PC): no line, nothing else changes', A.smallPrint(P({ pagesSeparate: true }), NOW).filter((l) => l === SEPARATE).length === 1 &&
  !A.smallPrint(P(), NOW).includes(SEPARATE) && A.smallPrint(P({ pagesSeparate: true }), NOW).filter((l) => l !== SEPARATE).join('|') === A.smallPrint(P(), NOW).join('|'))
check('in service mode too', A.smallPrint(S({ pagesSeparate: true }), NOW).includes(SEPARATE) && !A.smallPrint(S(), NOW).includes(SEPARATE))

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exit(failed ? 1 : 0)
