import { pathToFileURL } from 'node:url'
import path from 'node:path'
import fs from 'node:fs'
import { createRequire } from 'node:module'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f)).href)
const P = await core('pinning.ts')
const C = await core('confirmations.ts')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}

const chat = (extra) => ({ id: 'c:1', title: 'Fix the build', status: 'idle', source: 'VS Code', cwd: 'Z:\\demo', updatedAt: 1, ...extra })
const acct = (name, label, pinningLogin) => ({ name, label, pinningLogin })
const overview = (canPin) => ({ canPin, accounts: [acct('a', 'Team-A', true), acct('b', 'Team-B', true), acct('c', 'Side', false)] })

console.log('core: pinning from the phone')
check('only chats in VS Code can be pinned', P.canPinChat(chat()) && !P.canPinChat(chat({ source: 'Terminal' })) && !P.canPinChat(chat({ source: 'Hub' })) &&
  !P.canPinChat(chat({ closed: true })))
check('without the Switcher\'s request code the phone says it needs Switcher 1.5', P.needsSwitcher(null) && P.needsSwitcher(overview(false)) && P.needsSwitcher({ accounts: [] }) && !P.needsSwitcher(overview(true)))
const choices = P.pinChoices(overview(true), chat({ pinned: { name: 'b', label: 'Team-B' } }))
check('the accounts offered are those with a usable pinning login, the current pin marked', JSON.stringify(choices) ===
  JSON.stringify([{ name: 'a', label: 'Team-A', current: false }, { name: 'b', label: 'Team-B', current: true }]))
check('no overview, no choices', P.pinChoices(null, chat()).length === 0)
check('a chat\'s pin in words', P.pinWords(chat()) === 'Not pinned' && P.pinWords(chat({ pinned: { name: 'b', label: 'Team-B' } })) === 'Pinned to Team-B')
check('each answer has a title and a tone', P.pinOutcome({ ok: true, state: 'reopened', kind: 'pinChat' }).title === 'Pinned and reopened' &&
  P.pinOutcome({ ok: true, state: 'waiting', kind: 'pinChat' }).tone === 'info' && P.pinOutcome({ ok: true, state: 'needs-reopen', kind: 'pinChat' }).title === 'Pinned, reopen it by hand to move it' &&
  P.pinOutcome({ ok: true, state: 'unpinned', kind: 'unpinChat' }).title === 'Unpinned' && P.pinOutcome({ ok: false, state: 'expired', kind: 'pinChat' }).tone === 'error' &&
  P.pinOutcome({ ok: true, state: 'something-new', kind: 'unpinChat' }).title === 'Unpinned')
check('an unpin that needs a reopen says Unpinned, never Pinned', P.pinOutcome({ ok: true, state: 'needs-reopen', kind: 'unpinChat' }).title === 'Unpinned, reopen it by hand to move it')
const waits = [{ chatId: 'c:1', kind: 'pinChat', account: 'b', since: 1 }]
check('waiting is found by chat, and said in words', P.waitingFor(waits, 'c:1') === waits[0] && P.waitingFor(waits, 'c:2') === null &&
  P.waitingText(waits[0], () => 'Team-B') === 'Asked VS Code to pin this chat to Team-B…' && /unpin/.test(P.waitingText({ ...waits[0], kind: 'unpinChat', account: null }, () => '')))
const pin = C.confirmations.pinChat(chat(), 'Team-B')
check('pinning asks first, and says the work in progress is not interrupted', /Pin .Fix the build. to Team-B\?/.test(pin.title) && /when its current reply finishes/.test(pin.description) &&
  /isn't interrupted/.test(pin.description) && pin.confirm === 'Pin' && !pin.destructive)
const unpin = C.confirmations.unpinChat(chat({ pinned: { name: 'b', label: 'Team-B' } }))
check('unpinning asks first and names the account it leaves', /Unpin/.test(unpin.title) && /Team-B/.test(unpin.description) && unpin.confirm === 'Unpin')
check('no em dashes in any of the words', ![pin.title, pin.description, unpin.title, unpin.description, P.waitingText(waits[0], () => 'x')].some((t) => t.includes('\u2014')))

const REAL = process.env.SWITCHER_REQUESTS || path.join(import.meta.dirname, '..', '..', 'switcher-for-claude-code', 'lib', 'requests.js')
if (fs.existsSync(REAL)) {
  const states = Object.values(createRequire(import.meta.url)(REAL).STATES || {})
  check('the real lib has states to word', states.length >= 7, String(states))
  const isError = (st) => st === 'failed' || st === 'expired'
  const bad = states.filter((st) => ['pinChat', 'unpinChat'].some((kind) => {
    const o = P.pinOutcome({ ok: !isError(st), state: st, kind })
    return !o.title || (kind === 'unpinChat' && /^Pinned/.test(o.title)) || (isError(st) && o.tone !== 'error')
  }))
  check('every real state has a title, an unpin never says Pinned, and failed and expired are errors', bad.length === 0, bad.join(','))
} else console.log('(the Switcher\'s source is not next to this repo: its real states are not tried)')

console.log('\n' + passed + ' passed, ' + failed + ' failed')
process.exit(failed ? 1 : 0)
