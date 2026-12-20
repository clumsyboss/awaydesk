const features = require('./features')
const remote = require('./remote')

const ACCESS = { on: 'on', off: 'off', connecting: 'connecting', problem: 'has a problem' }
const SOURCE = { 'vscode-extension': 'the Claude Code extension of VS Code', standalone: 'the Claude Code program installed on its own', 'agent-sdk': 'the Agent SDK\'s own program', override: 'the program set in CLAUDE_HUB_CLAUDE' }

const TURN_ON_AGAIN = 'Turn it on again from Remote access (Awaydesk: Remote access).'
const DISABLED = 'Awaydesk is disabled. ' + TURN_ON_AGAIN
const NOT_SET_UP = 'Not set up yet: Awaydesk: Remote access sets it up.'
const UNFINISHED = 'Disable Awaydesk did not finish; run it again.'
const OLD_SWITCHER = 'Remote access is set up from Switcher for Claude Code, and this version is too old. Update it to continue.'
const OFF_SWITCHER = 'Remote access is set up from Switcher for Claude Code, which is turned off or not installed here. Turn it on or install it to continue.'

const notSetUp = (access) => !access || (!access.setUp && !access.on)
const ended = (t) => (/[.!?…]$/.test(t) ? t : t + '.')

function accessText(access) {
  if (notSetUp(access)) return 'not set up yet'
  const s = ACCESS[access.state] || String(access.state || 'unknown')
  const problem = access.problem && typeof access.problem === 'object' ? access.problem.text || access.problem.sentence : access.problem
  return s + (access.state === 'problem' && problem ? ': ' + problem : '')
}

function attention(view) {
  const st = view.state || null
  if (st && (st.stage === 'disabled' || st.stage === 'disabling')) return null
  if (view.record && view.record.disabled) return null
  if (view.switcher === 'old') return { cause: 'needs a Switcher update', say: 'Remote access needs a newer Switcher for Claude Code.', click: 'Click to update it.' }
  if (view.switcher === 'off') return { cause: 'needs the Switcher', say: 'Remote access needs Switcher for Claude Code, which is turned off or not installed here.', click: 'Click to see what to do.' }
  const phone = view.probe && view.probe.status ? view.probe.status.phone : null
  const p = st ? st.problem : phone ? remote.problemOf(phone) : null
  const open = 'Click to open Remote access.'
  if (p && p.kind === 'unreachable') return { cause: 'can\'t connect', say: 'Remote access can\'t reach the Awaydesk (beta) service. It keeps trying.', click: open, access: true }
  if (p && p.kind === 'refused') return { cause: 'no slot today', say: 'The Awaydesk (beta) service has no slot for this PC today. It keeps trying by itself.', click: open, access: true }
  if (p && p.kind === 'notRunning' && !p.starting) return { cause: 'not running', say: 'Awaydesk isn\'t running on this PC, so your devices can\'t reach it.', click: open, access: true }
  if (p && p.kind === 'service' && !p.passing) return { cause: 'has a problem', say: p.text ? ended(p.text) : 'See Remote access.', click: open, access: true }
  if (st && !p && st.stage === 'new' && view.setUp) return { cause: 'setup not finished', say: 'Remote access is not finished setting up.', click: 'Click to continue.', access: true }
  return null
}

function bar(view) {
  const a = attention(view)
  if (!a) return null
  const named = features.hasFeature(features.MAIN, 'statusCause')
  return { text: '$(warning) Remote access' + (named ? ': ' + a.cause : ''), tooltip: a.say + ' ' + a.click, command: 'awaydesk.pair' }
}

function answer(view) {
  const pr = view.probe || { state: 'none' }
  const rec = view.record
  const needs = (why) => 'Needs attention: ' + why
  if (!view.setUp) return NOT_SET_UP
  if (rec && rec.disabled) return rec.disabled.finished === false ? needs(UNFINISHED) : 'Awaydesk is disabled.'
  const a = attention(view)
  if (a) return needs('Remote access: ' + a.cause + '. ' + a.say)
  if (pr.state === 'none') return needs('the Hub is not running.')
  if (pr.state === 'other') return needs('another program is using the Hub\'s port.')
  if (pr.state === 'other-hub') return needs('another Hub is running, not Awaydesk\'s own copy.')
  const st = pr.status || {}
  const c = st.claude || {}
  if (!c.found) return needs('Claude Code was not found on this PC.')
  if (view.hooksNote) return needs('Claude Code\'s settings could not be changed.')
  const p = view.state ? view.state.problem : st.phone ? remote.problemOf(st.phone) : null
  if (p && p.passing && p.text) return 'Nothing needs you now. ' + p.text
  return 'Everything is working.'
}

function when(ms) {
  if (!ms) return 'unknown'
  const d = new Date(ms)
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString()
}

function lines(view) {
  const out = []
  const shown = features.hasFeature(features.MAIN, 'statusCause')
  if (shown) out.push(answer(view))
  const starts = view.platform === 'darwin' ? 'Starts when you log in to this Mac: ' : 'Starts with Windows: '
  const pr = view.probe || { state: 'none' }
  const rec = view.record
  const off = !!(view.setUp && rec && rec.disabled)
  if (!view.setUp) { if (!shown) out.push('Awaydesk is not set up on this PC yet. Awaydesk: Remote access sets it up.') }
  else out.push('Awaydesk is set up: the copy in use is version ' + rec.version + ' in ' + rec.hub + '.')
  if (view.hooksNote) out.push(view.hooksNote)
  if (off) {
    out.push((shown ? TURN_ON_AGAIN : DISABLED) + (rec.disabled.kept === false ? ' This PC\'s record on the Awaydesk (beta) service was deleted, so Remote access is set up again as for a new PC.' : ''))
    if (rec.disabled.finished === false && !shown) out.push(UNFINISHED)
  }
  const switcherSaid = shown && view.setUp && !off
  if (view.switcher === 'old' && !switcherSaid) out.push(OLD_SWITCHER)
  else if (view.switcher === 'off' && !switcherSaid) out.push(OFF_SWITCHER)
  if (pr.state === 'none') {
    out.push('The Hub: not running' + (view.setUp && !off ? ' (Awaydesk: Start starts it).' : '.'))
    out.push('Data folder: ' + view.data)
    if (view.setUp) out.push(starts + (rec.startWithWindows === false ? 'no' : 'yes'))
    return out
  }
  if (pr.state === 'other') {
    out.push('The Hub: another program is using port ' + view.port + ', which the Awaydesk Hub needs, so it is not running.')
    return out
  }
  const st = pr.status
  const h = st.hub
  if (pr.state === 'other-hub') out.push('The Hub: another Hub is running, from ' + h.folder + ' (not Awaydesk\'s own copy).')
  else out.push('The Hub: running, version ' + h.version + ', since ' + when(h.startedAt) + ', process ' + h.pid + '.')
  out.push('  Its folder: ' + h.folder)
  out.push('  Node: ' + h.nodeVersion + ', ' + h.node)
  out.push('Data folder: ' + h.data)
  out.push('Ports: ' + h.port + ' on this PC, ' + h.proxyPort + ' for HTTPS through Tailscale.')
  const c = st.claude || {}
  if (c.found) out.push('Claude Code: version ' + c.version + ', ' + (SOURCE[c.source] || c.source) + ', ' + c.path + '.')
  else out.push('Claude Code: not found. ' + (c.sentence || ''))
  const hk = st.hooks || {}
  out.push('Hooks in Claude Code\'s settings: ' + (hk.installed ? 'yes' : 'no') + (hk.file ? ' (' + hk.file + ')' : '') + '.')
  const si = st.signIn || {}
  out.push(starts + (si.on ? 'yes' + (si.kind === 'script' ? ' (an earlier install\'s script)' : '') : 'no') + '.')
  const a = shown ? attention(view) : null
  const said = a && a.access && st.phone && st.phone.state === 'problem'
  out.push('Remote access: ' + (said ? (a.cause === 'not running' ? ACCESS.problem : a.cause) + '.' : ended(accessText(st.phone))))
  return out
}

module.exports = { attention, bar, lines, answer, accessText, DISABLED }
