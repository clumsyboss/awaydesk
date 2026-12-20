const w = require('./world')
const summary = require('../lib/summary')
const remote = require('../lib/remote')
const { check } = w

const T0 = 1764500000000
const record = { setUp: true, version: '0.3.0', hub: 'X:/made-up/hub', startWithWindows: true }
const hubStatus = (phone) => ({ hub: { version: '0.3.0', startedAt: T0, pid: 1, folder: 'X:/made-up/hub', nodeVersion: 'v22', node: 'node', data: 'X:/made-up/data', port: 1, proxyPort: 2 },
  claude: { found: true, version: '9.9.9', source: 'standalone', path: 'X:/made-up/claude' }, hooks: { installed: true }, signIn: { on: true }, phone })
const ON = { ok: true, setUp: true, on: true, state: 'on', problem: null, warning: null, notice: null, service: null }
const CERT = 'A certificate for this PC’s address appeared in the public logs that this PC did not ask for. If you didn’t set up Remote access again elsewhere, someone may control your DNS: turn Remote access off and check your DNS account.'
const ADDRESS = 'The address could not be changed; the previous address is still in use. Reset it again.'
const ALLOWANCE = 'Today’s data allowance for Remote access is used up. It starts again at 01:00.'

function views(phone, o) {
  const x = Object.assign({ stage: 'ready', switcher: 'fine', setUp: true, probe: null }, o || {})
  const state = x.state || { stage: x.stage, problem: x.problem !== undefined ? x.problem : remote.problemOf(phone, T0) }
  const probe = x.probe || { state: 'ours', status: hubStatus(phone) }
  return {
    bar: { state, setUp: x.setUp, switcher: x.switcher },
    status: { state, setUp: x.setUp, record: x.record || record, probe, port: 1, data: 'X:/made-up/data', switcher: x.switcher, hooksNote: null, platform: 'win32' },
  }
}

const cases = {
  'an unrequested certificate while on': views(Object.assign({}, ON, { warning: CERT })),
  'the address not changed while on': views(Object.assign({}, ON, { addressNotChanged: ADDRESS })),
  'off after the service closed the slot': views({ ok: true, setUp: true, on: false, state: 'off', problem: 'The Awaydesk (beta) service closed this PC’s slot.', service: null }),
  'no slot today': views({ ok: true, setUp: true, on: true, state: 'connecting', problem: null, service: { waiting: true, nextAskAt: T0 + 86400e3, lastError: { code: 'ceiling' } } }),
  'the service out of reach': views({ ok: true, setUp: true, on: true, state: 'connecting', problem: null, service: { waiting: true, lastError: { code: 'busy' } } }),
  'the Hub not running': views(ON, { problem: { kind: 'notRunning' }, probe: { state: 'none' } }),
  'setup not finished': views({ ok: true, setUp: false, on: false, state: 'off' }, { stage: 'new' }),
  'an old Switcher': views(ON, { switcher: 'old' }),
  'no Switcher': views(ON, { switcher: 'off' }),
}

function main() {
  console.log('-- when the bar names a cause, "Show status" starts with the same cause --')
  for (const [name, v] of Object.entries(cases)) {
    const b = summary.bar(v.bar)
    const first = summary.lines(v.status)[0]
    const cause = b ? b.text.replace(/^\$\(warning\) /, '') : null
    check(name + ': the bar shows, and "Show status" starts with "Needs attention: ' + cause + '"', !!b && first.startsWith('Needs attention: ' + cause + '.') && summary.answer(v.status) === first, JSON.stringify({ bar: b && b.text, first }))
  }

  console.log('-- a passing notice is not a problem --')
  {
    const v = views(Object.assign({}, ON, { notice: ALLOWANCE, limitNotice: true }))
    const b = summary.bar(v.bar)
    const first = summary.lines(v.status)[0]
    check('the day\'s data allowance: the bar stays hidden', b === null, JSON.stringify(b))
    check('... and "Show status" does not say "Needs attention" nor "Everything is working", it says the notice', !/^Needs attention/.test(first) && !/Everything is working/.test(first) && first.includes(ALLOWANCE), first)
    check('... the Switcher\'s pop-up still gets the Hub\'s sentence', remote.problemOf(v.status.probe.status.phone, T0).text === ALLOWANCE)
    const both = views(Object.assign({}, ON, { notice: ALLOWANCE, warning: CERT }))
    check('a notice with a real warning: the warning shows', !!summary.bar(both.bar) && summary.lines(both.status)[0].startsWith('Needs attention: Remote access: has a problem.') && summary.lines(both.status)[0].includes(CERT))
  }

  console.log('-- nothing wrong: hidden, and "Everything is working." --')
  {
    const v = views(ON)
    check('the bar is hidden and the answer is "Everything is working."', summary.bar(v.bar) === null && summary.lines(v.status)[0] === 'Everything is working.')
    const noState = views(Object.assign({}, ON, { warning: CERT }), { state: null })
    noState.status.state = null
    check('without the controller\'s state, "Show status" reads the Hub\'s answer by the same rule', summary.lines(noState.status)[0].startsWith('Needs attention: Remote access: has a problem.'), summary.lines(noState.status)[0])
  }

  console.log('-- no line said twice --')
  const once = (lines, phrases) => phrases.every((p) => lines.filter((l) => l.includes(p)).length <= 1)
  const PHRASES = ['Remote access sets it up', 'did not finish', 'Awaydesk is disabled', 'too old', 'newer Switcher', 'turned off or not installed', 'Turn it on again']
  const notSetUp = summary.lines({ setUp: false, probe: { state: 'none' }, data: 'd', switcher: 'fine' })
  check('not set up: said once', once(notSetUp, PHRASES) && /not set up/i.test(notSetUp[0]), notSetUp.join(' | '))
  const unfinished = summary.lines({ setUp: true, record: Object.assign({}, record, { disabled: { finished: false } }), probe: { state: 'none' }, data: 'd', switcher: 'fine' })
  check('a Disable that did not finish: said once', once(unfinished, PHRASES) && /^Needs attention: Disable Awaydesk did not finish/.test(unfinished[0]), unfinished.join(' | '))
  const disabled = summary.lines({ setUp: true, record: Object.assign({}, record, { disabled: { finished: true } }), probe: { state: 'none' }, data: 'd', switcher: 'fine' })
  check('disabled: said once, and how to turn it on again is still there', once(disabled, PHRASES) && disabled[0] === 'Awaydesk is disabled.' && disabled.some((l) => /Turn it on again/.test(l)), disabled.join(' | '))
  for (const k of ['old', 'off']) {
    const l = summary.lines(cases[k === 'old' ? 'an old Switcher' : 'no Switcher'].status)
    check('the Switcher ' + k + ': said once', once(l, PHRASES), l.join(' | '))
  }
  console.log('-- one problem is said once, and no line ends in two periods --')
  {
    const BUSY = 'The Awaydesk (beta) service is busy or can’t be reached right now. Your PC will keep trying by itself.'
    const mac = views({ ok: true, setUp: true, on: true, state: 'problem', problem: BUSY, service: { waiting: true, nextAskAt: T0 + 86400e3, lastError: { code: 'rate', text: BUSY } } })
    const l = summary.lines(mac.status)
    const later = l.slice(1).join(' | ')
    check('Kit 172: "no slot today" first, and no later line says it again in other words', l[0].startsWith('Needs attention: Remote access: no slot today.') &&
      !/busy or can.t be reached|has a problem|no slot for this PC/.test(later) && l.includes('Remote access: no slot today.'), l.join(' | '))
    const service = views(Object.assign({}, ON, { state: 'problem', problem: 'The service said something odd.' }))
    const ls = summary.lines(service.status)
    check('a problem only the Hub\'s words say: said in the first line, and the Remote access line does not say it again', ls[0].includes('The service said something odd.') &&
      ls.filter((x) => x.includes('The service said something odd')).length === 1 && ls.includes('Remote access: has a problem.'), ls.join(' | '))
    const plain = summary.lines(Object.assign({}, cases['no slot today'].status, { state: null, probe: { state: 'ours', status: hubStatus({ ok: true, setUp: true, on: true, state: 'problem', problem: 'Something is wrong.', service: null }) } }))
    const every = [].concat(l, ls, plain, ...Object.values(cases).map((v) => summary.lines(v.status)))
    check('the first line says "has a problem" once, then the Hub\'s sentence', (ls[0].match(/has a problem/g) || []).length === 1 && ls[0] === 'Needs attention: Remote access: has a problem. The service said something odd.', ls[0])
    const twoDots = (x) => /(^|[^.])\.\s*\.(?!\.)/.test(x)
    check('no line has a double period', every.length > 40 && !every.some(twoDots), every.filter(twoDots).join(' | '))
    check('a sentence that already ends a line is not given another period', summary.accessText({ setUp: true, on: true, state: 'problem', problem: 'Something is wrong.' }) === 'has a problem: Something is wrong.' &&
      summary.lines({ setUp: true, record, probe: { state: 'ours', status: hubStatus({ ok: true, setUp: true, on: true, state: 'problem', problem: 'Something is wrong.', service: null }) }, port: 1, data: 'd', switcher: 'fine', platform: 'win32' }).some((x) => x === 'Remote access: has a problem.' || x === 'Remote access: has a problem: Something is wrong.'))
  }

  const all = [].concat(...Object.values(cases).map((v) => summary.lines(v.status)))
  check('no "phone", no em dash', !/phone|\u2014/i.test(all.join(' ')))
  w.done()
}

main()
