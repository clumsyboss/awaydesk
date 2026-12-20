const crypto = require('crypto')
const fs = require('fs')
const os = require('os')
const path = require('path')

const PREFIX = '.hub-signin-'

const ADOPT_TEXT = {
  'no-login': 'Claude Code finished without leaving a login.',
  'no-identity': 'Claude Code didn\'t say which account signed in.',
  locked: 'The account was busy (a renewal or a switch in VS Code). Try again in a minute.',
  conflict: 'Its logins changed while saving. Try again.',
  'held-in-use': 'Another account\'s login is held in this account\'s pinning folder, and a chat still runs on it. Close those chats, then try again.',
  error: 'The logins couldn\'t be exchanged just now.',
  'no-main': 'This account has no saved main login to exchange with.',
  'no-pinning': 'This account has no pinning login to exchange with.',
  ended: 'That login has already ended.',
}

const END_TEXT = {
  cancelled: 'Signing in was cancelled. Nothing changed.',
  'timed out': 'Signing in took more than 15 minutes, so it stopped. Nothing changed.',
  exited: 'Claude Code stopped before the sign-in finished. Nothing changed.',
  error: 'Signing in couldn\'t start.',
}

class PhoneSignIn {
  constructor(opts) {
    const o = opts || {}
    this.switcher = o.switcher
    this.logins = o.logins
    this.root = o.root
    this.home = o.home || os.homedir()
    this.platform = o.platform || process.platform
    this.arch = o.arch || process.arch
    this.labelOf = o.labelOf || ((n) => n)
    this.log = o.log || (() => {})
    this.onChange = o.onChange || (() => {})
    this.onDone = o.onDone || (() => {})
    this.spawn = o.spawn || null
    this.timeoutMs = o.timeoutMs
    this.pollMs = o.pollMs
    this.graceMs = o.graceMs
    this.current = null
    this.cleanedUp = false
  }

  lib() { return this.switcher ? this.switcher.loginsLib() : null }

  state() {
    const c = this.current
    if (!c) return null
    return { name: c.name, label: this.labelOf(c.name), kind: c.kind, phase: c.phase, url: c.url, codeSent: c.codeSent }
  }

  changed() { this.onChange(this.state()) }

  binary(L) {
    let bin = null
    try { bin = L.claude.resolveBin() } catch {  }
    if (bin && (this.platform !== 'win32' || /\.exe$/i.test(bin))) return bin
    try {
      const own = require('./claudebin').vscodePrograms(this.home, this.platform, this.arch)
      if (own.length) return own[0].path
    } catch {  }
    let bundled = []
    try { bundled = L.claude.bundled(this.home, [], this.platform) || [] } catch {  }
    return bundled.find((p) => { try { return fs.statSync(p).isFile() } catch { return false } }) || null
  }

  cleanupLeftovers(L) {
    if (this.cleanedUp) return
    this.cleanedUp = true
    let names = []
    try { names = fs.readdirSync(path.join(this.root, 'accounts')) } catch { return }
    for (const n of names) if (n.startsWith(PREFIX)) this.removeDir(L, path.join(this.root, 'accounts', n))
  }

  async removeDir(L, dir) {
    try { if (L && L.credstore) L.credstore.remove(dir) } catch (e) { this.log('sign-in folder login cleanup: ' + (e && e.message)) }
    try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) } catch (e) { this.log('sign-in folder cleanup: ' + (e && e.message)) }
  }

  start(name, kind) {
    const L = this.lib()
    if (!L) return { ok: false, text: 'Signing in from a device needs Switcher for Claude Code 1.4 or later in VS Code.' }
    if (kind !== 'main' && kind !== 'pinning') return { ok: false, text: 'That isn\'t a kind of sign-in.' }
    if (this.current) return { ok: false, text: 'A sign-in for ' + this.labelOf(this.current.name) + ' is under way. Finish or cancel it first.' }
    this.cleanupLeftovers(L)
    const bin = this.binary(L)
    if (!bin) return { ok: false, text: 'Claude Code\'s command-line tool wasn\'t found on the PC.' }
    let email = null
    try { email = (L.profiles.readMeta(this.root, name) || {}).email || null } catch {  }

    const dir = path.join(this.root, 'accounts', PREFIX + crypto.randomBytes(6).toString('hex'))
    let handle
    try {
      fs.mkdirSync(dir, { recursive: true })
      handle = L.signin.start({ bin, configDir: dir, email, spawn: this.spawn || undefined, log: this.log,
        timeoutMs: this.timeoutMs, pollMs: this.pollMs, graceMs: this.graceMs })
    } catch (e) {
      this.removeDir(L, dir)
      this.log('sign-in for ' + name + ' couldn\'t start: ' + (e && e.message))
      return { ok: false, text: 'Signing in couldn\'t start: ' + ((e && e.message) || 'something went wrong') }
    }
    const c = { name, kind, dir, handle, phase: 'starting', url: null, codeSent: false }
    this.current = c
    this.log('signing in ' + name + ' from the phone (' + (kind === 'main' ? 'main login' : 'pinning login') + ')')
    handle.url.then((url) => {
      if (this.current !== c || !url) return
      if (!/^https:\/\//i.test(url)) return
      c.url = url
      c.phase = 'open'
      this.changed()
    })
    handle.done.then((res) => this.finish(c, L, res), (e) => this.finish(c, L, { ok: false, reason: 'error', detail: e && e.message }))
    this.changed()
    return { ok: true, text: null }
  }

  sendCode(code) {
    const c = this.current
    if (!c || c.phase === 'saving') return { ok: false, text: 'There\'s no sign-in waiting for a code.' }
    const clean = typeof code === 'string' ? code.trim() : ''
    if (!clean || clean.length > 4096 || /[\r\n]/.test(clean)) return { ok: false, text: 'That doesn\'t look like a code. Copy it from the browser and paste it again.' }
    if (!c.handle.sendCode(clean)) return { ok: false, text: 'Claude Code isn\'t waiting for a code any more.' }
    c.codeSent = true
    c.phase = 'checking'
    this.changed()
    return { ok: true, text: null }
  }

  cancel() {
    const c = this.current
    if (!c) return { ok: false, text: 'There\'s no sign-in to cancel.' }
    if (c.phase === 'saving') return { ok: false, text: 'It\'s being saved now, so it can\'t be cancelled.' }
    c.handle.cancel()
    return { ok: true, text: null }
  }

  async finish(c, L, res) {
    if (this.current !== c) return
    let out
    try {
      if (!res || !res.ok) {
        out = { ok: false, text: END_TEXT[res && res.reason] || END_TEXT.error }
      } else {
        c.phase = 'saving'
        this.changed()
        out = await this.adopt(c, L)
      }
    } catch (e) {
      this.log('sign-in for ' + c.name + ' couldn\'t be saved: ' + (e && e.message))
      out = { ok: false, text: 'The login couldn\'t be saved: ' + ((e && e.message) || 'something went wrong') + '. Nothing changed.' }
    }
    await this.removeDir(L, c.dir)
    this.current = null
    this.log('sign-in for ' + c.name + ' from the phone: ' + (out.ok ? 'saved' : 'not saved'))
    this.changed()
    this.onDone(Object.assign({ name: c.name }, out))
  }

  async adopt(c, L) {
    const label = this.labelOf(c.name)
    let active = false
    try { active = L.profiles.activeProfile(this.root) === c.name } catch {  }
    const mode = c.kind === 'pinning' ? 'pinning'
      : this.logins && this.logins.usesPinning(c.name) ? 'main-keep-old-for-pinning' : 'main-only'
    const r = await L.logins.adoptNewLogin(this.root, c.name, c.dir, { mode, active })
    if (!r || !r.ok) {
      if (r && r.reason === 'different-account') {
        const who = (r.who && r.who.email) || 'another account'
        return { ok: false, differentAccount: who, text: 'That signed in as ' + who + ', not ' + label + ', so nothing was saved. If the browser is signed in to another account, sign out there (or use a private tab) and try again.' }
      }
      return { ok: false, text: (ADOPT_TEXT[r && r.reason] || 'The Switcher couldn\'t save it (' + ((r && r.reason) || 'unknown') + ').') + ' Nothing changed.' }
    }
    const days = (x) => (x && x.expiresAt ? Math.max(0, Math.floor((x.expiresAt - Date.now()) / 86400000)) : null)
    const lasts = (x) => (days(x) === null ? '' : ' It lasts ' + days(x) + ' days.')
    if (c.kind === 'pinning') return { ok: true, text: 'Added a pinning login for ' + label + '.' + lasts(r.pinning) + ' Pinned chats and folders use it from their next start.' }
    let text = 'Signed ' + label + ' in again.' + lasts(r.main)
    if (active) text += ' It\'s in use on the PC now.'
    if (r.kept === 'old-main') {
      text += ' The previous login is kept for pinning' + (r.oldDaysLeft !== null && r.oldDaysLeft !== undefined ? ' (' + r.oldDaysLeft + ' days left)' : '') + '.'
      if (typeof r.oldDaysLeft === 'number' && r.oldDaysLeft < 3) text += ' It ends soon: add a new pinning login before then.'
    }
    return { ok: true, text }
  }

  close() { if (this.current && this.current.phase !== 'saving') this.current.handle.cancel() }
}

module.exports = { PhoneSignIn, PREFIX }
