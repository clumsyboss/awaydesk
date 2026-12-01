const ACCESS = { on: 'on', off: 'off', connecting: 'connecting', problem: 'has a problem' }
const SOURCE = { 'vscode-extension': 'the Claude Code extension of VS Code', standalone: 'the Claude Code program installed on its own', 'agent-sdk': 'the Agent SDK\'s own program', override: 'the program set in CLAUDE_HUB_CLAUDE' }

const DISABLED = 'Awaydesk is disabled. Turn it on again from Remote access (Awaydesk: Remote access).'
const OLD_SWITCHER = 'Remote access is set up from Switcher for Claude Code, and this version is too old. Update it to continue.'
const OFF_SWITCHER = 'Remote access is set up from Switcher for Claude Code, which is turned off or not installed here. Turn it on or install it to continue.'

const notSetUp = (access) => !access || (!access.setUp && !access.on)

function accessText(access) {
  if (notSetUp(access)) return 'not set up yet'
  const s = ACCESS[access.state] || String(access.state || 'unknown')
  const problem = access.problem && typeof access.problem === 'object' ? access.problem.text || access.problem.sentence : access.problem
  return s + (access.state === 'problem' && problem ? ': ' + problem : '')
}

function bar(view) {
  const st = view.state || null
  if (st && (st.stage === 'disabled' || st.stage === 'disabling')) return null
  const to = (tooltip) => ({ text: '$(warning) Remote access', tooltip, command: 'awaydesk.pair' })
  if (view.switcher === 'old') return to('Remote access needs a newer Switcher for Claude Code. Click to update it.')
  if (view.switcher === 'off') return to('Remote access needs Switcher for Claude Code, which is turned off or not installed here. Click to see what to do.')
  if (!st) return null
  const p = st.problem
  if (p && p.kind === 'unreachable') return to('Remote access can\'t reach the Awaydesk (beta) service. It keeps trying. Click to open Remote access.')
  if (p && p.kind === 'refused') return to('The Awaydesk (beta) service has no slot for this PC today. It keeps trying by itself. Click to open Remote access.')
  if (p && p.kind === 'notRunning' && !p.starting) return to('Awaydesk isn\'t running on this PC, so your devices can\'t reach it. Click to open Remote access.')
  if (p && p.kind === 'service') return to('Remote access has a problem: ' + (p.text || 'see Remote access') + ' Click to open Remote access.')
  if (!p && st.stage === 'new' && view.setUp) return to('Remote access is not finished setting up. Click to continue.')
  return null
}

function when(ms) {
  if (!ms) return 'unknown'
  const d = new Date(ms)
  return d.toLocaleDateString() + ' ' + d.toLocaleTimeString()
}

function lines(view) {
  const out = []
  const pr = view.probe || { state: 'none' }
  const rec = view.record
  const off = !!(view.setUp && rec && rec.disabled)
  if (!view.setUp) out.push('Awaydesk is not set up on this PC yet. Awaydesk: Remote access sets it up.')
  else out.push('Awaydesk is set up: the copy in use is version ' + rec.version + ' in ' + rec.hub + '.')
  if (view.hooksNote) out.push(view.hooksNote)
  if (off) {
    out.push(DISABLED + (rec.disabled.kept === false ? ' This PC\'s record on the Awaydesk (beta) service was deleted, so Remote access is set up again as for a new PC.' : ''))
    if (rec.disabled.finished === false) out.push('Disable Awaydesk did not finish; run it again.')
  }
  if (view.switcher === 'old') out.push(OLD_SWITCHER)
  else if (view.switcher === 'off') out.push(OFF_SWITCHER)
  if (pr.state === 'none') {
    out.push('The Hub: not running' + (view.setUp && !off ? ' (Awaydesk: Start starts it).' : '.'))
    out.push('Data folder: ' + view.data)
    if (view.setUp) out.push('Starts with Windows: ' + (rec.startWithWindows === false ? 'no' : 'yes'))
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
  out.push('Starts with Windows: ' + (si.on ? 'yes' + (si.kind === 'script' ? ' (an earlier install\'s script)' : '') : 'no') + '.')
  out.push('Remote access: ' + accessText(st.phone) + '.')
  return out
}

module.exports = { bar, lines, accessText, DISABLED }
