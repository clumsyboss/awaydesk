const fs = require('fs')
const os = require('os')
const path = require('path')

const EXTENSION_DIRS = ['.vscode/extensions', '.vscode-insiders/extensions', '.cursor/extensions', '.windsurf/extensions', '.vscode-oss/extensions']

const NEEDS = {
  switchLib: ['switchAccount'],
  kickoff: ['startSession'],
  tracker: ['renew', 'poll', 'tick'],
  store: ['setDisplay', 'setKeepAlive', 'setAutoContinue'],
}

const NEEDS_LOGINS = {
  logins: ['info', 'dueReminders', 'adoptNewLogin', 'daysLeft', 'stateOf', 'wrapperLogin', 'hasLogin'],
  signin: ['start'],
  chatpins: ['read'],
  store: ['getPins'],
  profiles: ['activeProfile', 'readMeta'],
  claude: ['resolveBin', 'bundled'],
}

const NEEDS_WAITING = {
  autocontinue: ['readState', 'updateState', 'limitStop'],
}

const NEEDS_REQUESTS = { requests: ['submit', 'result', 'sweep'] }

const NO_WINDOW_TEXT = "VS Code isn't open on the PC, or its window hasn't loaded the updated Switcher, so it can't move the chat now. Open VS Code (or reload its window), then try again. Nothing was changed."
const OLD_WINDOW_TEXT = 'VS Code needs a reload to use this: its window still runs an older Switcher. Reload it, then try again. Nothing was changed.'

const versionOf = (v) => String(v || '0').split(/[.-]/).map((n) => Number(n) || 0)
const newer = (a, b) => {
  const x = versionOf(a)
  const y = versionOf(b)
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0)
  return false
}

function findSwitcher(home) {
  let best = null
  for (const rel of EXTENSION_DIRS) {
    const dir = path.join(home, rel)
    let names = []
    try { names = fs.readdirSync(dir) } catch { continue }
    for (const n of names) {
      const ext = path.join(dir, n)
      if (!fs.existsSync(path.join(ext, 'lib', 'switch.js'))) continue
      let pkg
      try { pkg = JSON.parse(fs.readFileSync(path.join(ext, 'package.json'), 'utf8')) } catch { continue }
      const commands = (pkg.contributes && pkg.contributes.commands) || []
      if (!commands.some((c) => c && c.command === 'claudeswitcher.globalSwitch')) continue
      if (!best || newer(pkg.version, best.version)) best = { dir: ext, version: pkg.version }
    }
  }
  return best && best.dir
}

class SwitcherActions {
  constructor(opts) {
    const o = opts || {}
    this.home = o.home || os.homedir()
    this.root = o.root
    this.dir = o.dir || null
    this.labelOf = o.labelOf || ((n) => n)
    this.log = o.log || (() => {})
    this.loaded = undefined
    this.queue = Promise.resolve()
  }

  lib() {
    if (this.loaded) return this.loaded
    const dir = this.dir || findSwitcher(this.home)
    if (!dir || dir === this.lacking) return null
    try {
      const loaded = {
        switchLib: require(path.join(dir, 'lib', 'switch.js')),
        kickoff: require(path.join(dir, 'lib', 'kickoff.js')),
        tracker: require(path.join(dir, 'lib', 'tracker.js')),
        store: require(path.join(dir, 'lib', 'store.js')),
        preferences: fs.existsSync(path.join(dir, 'lib', 'preferences.js')) ? require(path.join(dir, 'lib', 'preferences.js')) : null,
      }
      const missing = Object.entries(NEEDS).flatMap(([file, names]) =>
        names.filter((n) => !loaded[file] || typeof loaded[file][n] !== 'function').map((n) => file + '.' + n))
      if (missing.length) {
        this.log('the Switcher in ' + path.basename(dir) + ' lacks ' + missing.join(', ') + ': the phone can\'t act on accounts until it\'s updated')
        this.lacking = dir
        return null
      }
      this.loaded = loaded
      this.log('acting on accounts through the Switcher in ' + path.basename(dir))
    } catch (e) {
      this.log('couldn\'t load the Switcher\'s code: ' + (e && e.message))
      this.loaded = undefined
      return null
    }
    return this.loaded
  }

  available() { return !!this.lib() }

  loginsLib() {
    if (this.loginsLoaded) return this.loginsLoaded
    const dir = this.dir || findSwitcher(this.home)
    if (!dir || dir === this.loginsLacking) return null
    const file = (f) => path.join(dir, 'lib', f + '.js')
    if (!Object.keys(NEEDS_LOGINS).every((f) => fs.existsSync(file(f)))) {
      this.loginsLacking = dir
      return null
    }
    try {
      const loaded = {}
      for (const f of Object.keys(NEEDS_LOGINS)) loaded[f] = require(file(f))
      loaded.credstore = fs.existsSync(file('credstore')) ? require(file('credstore')) : null
      const missing = Object.entries(NEEDS_LOGINS).flatMap(([f, names]) =>
        names.filter((n) => typeof loaded[f][n] !== 'function').map((n) => f + '.' + n))
      if (missing.length) {
        this.log('the Switcher in ' + path.basename(dir) + ' lacks ' + missing.join(', ') + ': logins and pins don\'t show on the phone until it\'s updated')
        this.loginsLacking = dir
        return null
      }
      this.loginsLoaded = loaded
      this.log('logins and pins through the Switcher in ' + path.basename(dir))
    } catch (e) {
      this.log('couldn\'t load the Switcher\'s logins code: ' + (e && e.message))
      return null
    }
    return this.loginsLoaded
  }

  waitingLib() {
    if (this.waitingLoaded) return this.waitingLoaded
    const dir = this.dir || findSwitcher(this.home)
    if (!dir || dir === this.waitingLacking) return null
    const file = path.join(dir, 'lib', 'autocontinue.js')
    if (!fs.existsSync(file)) { this.waitingLacking = dir; return null }
    try {
      const loaded = { autocontinue: require(file) }
      const missing = NEEDS_WAITING.autocontinue.filter((n) => typeof loaded.autocontinue[n] !== 'function').map((n) => 'autocontinue.' + n)
      if (missing.length) {
        this.log('the Switcher in ' + path.basename(dir) + ' lacks ' + missing.join(', ') + ': waiting chats don\'t show on the phone until it\'s updated')
        this.waitingLacking = dir
        return null
      }
      this.waitingLoaded = loaded
      this.log('waiting chats through the Switcher in ' + path.basename(dir))
    } catch (e) {
      this.log('couldn\'t load the Switcher\'s auto-continue code: ' + (e && e.message))
      return null
    }
    return this.waitingLoaded
  }

  requestsLib() {
    if (this.requestsLoaded) return this.requestsLoaded
    const dir = this.dir || findSwitcher(this.home)
    if (!dir || dir === this.requestsLacking) return null
    const file = path.join(dir, 'lib', 'requests.js')
    if (!fs.existsSync(file)) { this.requestsLacking = dir; return null }
    try {
      const lib = require(file)
      const missing = NEEDS_REQUESTS.requests.filter((n) => typeof lib[n] !== 'function')
      if (missing.length) {
        this.log('the Switcher in ' + path.basename(dir) + ' lacks requests.' + missing.join(', requests.') + ': pinning from the phone is off until it\'s updated')
        this.requestsLacking = dir
        return null
      }
      this.requestsLoaded = lib
      this.log('pinning chats from the phone through the Switcher in ' + path.basename(dir))
    } catch (e) {
      this.log('couldn\'t load the Switcher\'s requests code: ' + (e && e.message))
      return null
    }
    return this.requestsLoaded
  }

  canPin() { return !!this.requestsLib() }

  requestPin(kind, sessionId, account, device) {
    const lib = this.requestsLib()
    if (!lib) return { ok: false, text: 'Pinning from a device needs Switcher 1.5 in VS Code.' }
    const w = this.windows()
    if (w && !w.count) return { ok: false, text: NO_WINDOW_TEXT }
    if (w && !w.current) return { ok: false, text: OLD_WINDOW_TEXT }
    let r
    try {
      const req = { kind: kind === 'unpinChat' ? 'unpinChat' : 'pinChat', sessionId, from: 'hub', device: device || 'phone', at: Date.now() }
      if (req.kind === 'pinChat') req.account = account
      r = lib.submit(this.root, req)
    } catch (e) { r = { ok: false, reason: e && e.message } }
    if (!r || !r.ok) {
      this.log('pin request refused: ' + (r && r.reason))
      return { ok: false, text: (r && typeof r.text === 'string' && r.text.trim()) || refusal(r && r.reason, this.labelOf(account)) }
    }
    return { ok: true, id: r.id }
  }

  windows() {
    const lib = this.requestsLib()
    if (!lib || typeof lib.alive !== 'function') return null
    let list
    try { list = lib.alive(this.root) } catch { return null }
    if (!Array.isArray(list)) return null
    const installed = this.installedVersion()
    const current = list.filter((x) => !x || typeof x.version !== 'string' || !installed || !newer(installed, x.version))
    return { count: list.length, current: current.length }
  }

  installedVersion() {
    const dir = this.dir || findSwitcher(this.home)
    if (!dir) return null
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version || null } catch { return null }
  }

  pinResult(id) {
    const lib = this.requestsLib()
    if (!lib) return null
    try { return lib.result(this.root, id) || null } catch { return null }
  }

  sweepRequests() {
    const lib = this.requestsLib()
    if (!lib) return
    try { lib.sweep(this.root) } catch (e) { this.log('request sweep: ' + (e && e.message)) }
  }

  run(action) {
    const result = this.queue.then(action, action)
    this.queue = result.catch(() => {})
    return result
  }

  switchTo(name) {
    return this.run(async () => {
      const lib = this.lib()
      const label = this.labelOf(name)
      if (!lib) return { ok: false, text: 'The Switcher isn\'t installed in VS Code, or is too old to switch from here.' }
      try {
        const res = await lib.switchLib.switchAccount(this.root, name, { log: this.log })
        if (!res.switched) return { ok: true, text: label + ' is live already.' }
        this.log('switched to ' + name + ' from the phone')
        return { ok: true, text: 'Now signed in as ' + label + '. Open chats use it from their next message; chats pinned to another account stay on theirs.' }
      } catch (e) {
        const code = e && e.code
        this.log('switch to ' + name + ' from the phone failed: ' + (code || (e && e.message)))
        if (code === 'UNSAVED') return { ok: false, text: 'The account Claude Code is using now isn\'t saved in the Switcher, so switching would lose its login. Save it from the Switcher in VS Code first.' }
        if (code === 'BUSY') return { ok: false, text: 'A background login renewal didn\'t finish. Nothing changed: try again in a minute.' }
        if (code === 'MOVING') return { ok: false, text: 'The live account kept changing in another window. Nothing changed: try again.' }
        if (code === 'CAPTURE') return { ok: false, text: 'The login in use now couldn\'t be saved to ' + this.labelOf(e.account) + ' first, so nothing changed. ' + ((e.cause && e.cause.message) || '') }
        if (code === 'NOTSAVED') return { ok: false, text: 'There\'s no saved account called ' + label + '.' }
        const why = String((e && e.message) || 'something went wrong').replace(/\.?$/, '.')
        return { ok: false, text: 'Couldn\'t switch: ' + why + (code === 'ENOIDENTITY' ? '' : ' Your previous login is still in place.') }
      }
    })
  }

  startSession(name) {
    return this.run(async () => {
      const lib = this.lib()
      const label = this.labelOf(name)
      if (!lib) return { ok: false, text: 'The Switcher isn\'t installed in VS Code, or is too old to start sessions from here.' }
      let res
      try { res = await lib.kickoff.startSession(this.root, name, { renew: lib.tracker.renew }) } catch (e) { res = { ok: false, reason: e && e.message } }
      if (!res || !res.ok) {
        this.log('start session for ' + name + ' from the phone failed: ' + (res && res.reason))
        return { ok: false, text: 'Couldn\'t start a session for ' + label + ': ' + ((res && res.reason) || 'something went wrong') + '.' }
      }
      this.log('started a 5-hour session for ' + name + ' from the phone')
      try { await lib.tracker.poll(this.root, name, { force: true }) } catch (e) { this.log('usage after start: ' + (e && e.message)) }
      return { ok: true, text: 'Started a 5-hour session for ' + label + '.' }
    })
  }

  hasPreferences() {
    const lib = this.lib()
    return !!(lib && lib.preferences)
  }

  setAccount(name, key, value) {
    return this.run(async () => {
      const lib = this.lib()
      const label = this.labelOf(name)
      if (!lib) return { ok: false, text: 'The Switcher isn\'t installed in VS Code.' }
      try {
        if (key === 'label') {
          const next = typeof value === 'string' ? value.trim() : ''
          if (!next || next.length > 40 || /[\r\n]/.test(next)) return { ok: false, text: 'A name has 1 to 40 characters, on one line.' }
          lib.store.setDisplay(this.root, name, { label: next })
          return { ok: true, text: label + ' is called ' + next + ' now.' }
        }
        if (key === 'color') {
          if (value !== null && !COLORS.includes(value)) return { ok: false, text: 'That isn\'t one of the Switcher\'s colours.' }
          lib.store.setDisplay(this.root, name, { color: value })
          return { ok: true, text: label + ' is ' + (value || 'plain') + ' now.' }
        }
        if (key === 'keepAlive') {
          lib.store.setKeepAlive(this.root, name, !!value)
          return { ok: true, text: 'Keep alive is ' + (value ? 'on' : 'off') + ' for ' + label + '.' }
        }
        if (key === 'remote' || key === 'artifacts') {
          if (!lib.preferences) return { ok: false, text: 'This Switcher is too old to change that from here.' }
          const on = !!value
          const set = key === 'remote' ? lib.preferences.setRemoteFor : lib.preferences.setArtifactsFor
          const r = set(this.root, name, on, { log: this.log })
          const what = (key === 'remote' ? 'Remote Control is ' : 'Artifacts are ') + (on ? 'on' : 'off') + ' for ' + label
          if (r.warning) return { ok: false, text: what + ', but Claude Code\'s settings couldn\'t be changed: ' + r.warning }
          const after = !r.applied ? '.' : key === 'remote'
            ? '. Chats already running keep their current connection until restarted.'
            : '. New chats follow it; restart a running chat to be sure it does.'
          return { ok: true, text: what + (key === 'artifacts' && on ? ' where Anthropic offers them' : '') + after }
        }
        return { ok: false, text: 'That can\'t be changed from here.' }
      } catch (e) {
        return { ok: false, text: 'Couldn\'t save that: ' + ((e && e.message) || 'something went wrong') }
      }
    })
  }

  setAutoContinue(patch) {
    return this.run(async () => {
      const lib = this.lib()
      if (!lib) return { ok: false, text: 'The Switcher isn\'t installed in VS Code.' }
      const p = patch && typeof patch === 'object' ? patch : {}
      const clean = {}
      for (const k of ['mode', 'pick', 'early']) if (k in p) clean[k] = p[k]
      try {
        const now = lib.store.setAutoContinue(this.root, clean)
        return { ok: true, text: 'Saved: when a chat hits its limit, ' + (AUTO_TEXT[now.mode] || AUTO_TEXT.ask) +
          (now.early ? '; and at ' + now.early + '% of its 5-hour limit it switches early' : '') + '.' }
      } catch (e) {
        return { ok: false, text: 'Couldn\'t save that: ' + ((e && e.message) || 'something went wrong') }
      }
    })
  }

  stopWaiting(id) {
    return this.run(async () => {
      const lib = this.waitingLib()
      if (!lib) return { ok: false, text: 'The Switcher in VS Code is too old to do that from here.' }
      if (typeof id !== 'string' || !id || id.length > 200) return { ok: false, text: 'That chat isn\'t waiting.' }
      const ac = lib.autocontinue
      let title = 'The chat'
      try {
        const e = ac.readState(this.root).stops[id]
        if (!e || e.state !== 'waiting') return { ok: false, text: 'That chat isn\'t waiting any more.' }
        title = '"' + String(e.title || 'The chat').slice(0, 60) + '"'
        let done = false
        const ran = ac.updateState(this.root, (s) => {
          if (s.stops[id] && s.stops[id].state === 'waiting') { s.stops[id].state = 'cancelled'; done = true }
        })
        if (ran === null) return { ok: false, text: 'The Switcher was busy. Nothing changed: try again.' }
        if (!done) return { ok: false, text: 'That chat isn\'t waiting any more.' }
      } catch (e) {
        return { ok: false, text: 'Couldn\'t stop waiting: ' + ((e && e.message) || 'something went wrong') }
      }
      this.log('stopped waiting for a chat from the phone')
      return { ok: true, text: 'Stopped waiting. ' + title + ' stays as it is until you continue it yourself.' }
    })
  }

  updateUsage() {
    return this.run(async () => {
      const lib = this.lib()
      if (!lib) return { ok: false, text: 'The Switcher isn\'t installed in VS Code.' }
      let results
      try { results = await lib.tracker.tick(this.root, { forcePoll: true }) } catch (e) {
        return { ok: false, text: 'Couldn\'t update usage: ' + ((e && e.message) || 'something went wrong') }
      }
      const failed = [...new Set((results || []).filter((r) => r && r.failed).map((r) => r.name))]
      this.log('usage updated from the phone' + (failed.length ? ' (' + failed.length + ' couldn\'t be read)' : ''))
      if (failed.length) return { ok: false, text: 'Updated, except ' + failed.map((n) => this.labelOf(n)).join(', ') + ', which couldn\'t be read just now.' }
      return { ok: true, text: 'Usage updated. The live account\'s figures come from Claude Code itself.' }
    })
  }
}

function refusal(reason, label) {
  switch (String(reason || '')) {
    case 'login-ended': return label + "'s pinning login has ended or ends within the hour: sign it in again from Accounts."
    case 'no-pinning-login': return label + ' has no pinning login. Add one from Accounts first.'
    case 'no-account': return "That account isn't saved in the Switcher."
    case 'bad-session': return "That chat can't be pinned: the Switcher doesn't recognise it."
    case 'too-many': return "Too many pin requests are waiting. Try again in a minute."
    case 'bad-kind':
    case 'bad-request': return "The Switcher couldn't make sense of that request. Update the Hub and the Switcher, then try again."
    default: return 'The Switcher refused the request.'
  }
}

const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink']

const AUTO_TEXT = {
  ask: 'you\'re asked what to do',
  wait: 'it waits for the limit to reset, then carries on',
  switch: 'it switches to another account and carries on',
  off: 'nothing happens, and the chat stays stopped',
}

module.exports = { EXTENSION_DIRS, SwitcherActions, findSwitcher, refusal, NO_WINDOW_TEXT, OLD_WINDOW_TEXT, COLORS, NEEDS, NEEDS_LOGINS, NEEDS_WAITING, NEEDS_REQUESTS }
