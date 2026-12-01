const fs = require('fs')
const path = require('path')

const DAY = 24 * 3600 * 1000
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

class Logins {
  constructor(opts) {
    const o = opts || {}
    this.switcher = o.switcher
    this.root = o.root
    this.file = o.file
    this.push = o.push
    this.labelOf = o.labelOf || ((n) => n)
    this.log = o.log || (() => {})
    this.reminding = false
  }

  lib() { return this.switcher ? this.switcher.loginsLib() : null }

  available() { return !!this.lib() }

  decorate(overview, now) {
    const L = this.lib()
    if (!L || !overview || !Array.isArray(overview.accounts)) return false
    const t = now || Date.now()
    let chats = []
    let folders = {}
    try { chats = L.chatpins.read(this.root) || [] } catch (e) { this.log('chat pins: ' + (e && e.message)) }
    try { folders = L.store.getPins(this.root) || {} } catch (e) { this.log('folder pins: ' + (e && e.message)) }
    for (const a of overview.accounts) {
      a.logins = { main: this.mainOf(L, a.loginExpiresAt, t), pinning: this.pinningOf(L, a.name, t) }
      a.pinned = {
        chats: chats.filter((p) => p && p.name === a.name).map((p) => ({ id: p.id, title: p.title || null })),
        folders: Object.entries(folders).filter(([, n]) => n === a.name).map(([f]) => f).sort(),
      }
    }
    return true
  }

  mainOf(L, expiresAt, now) {
    if (typeof expiresAt !== 'number' || !(expiresAt > 0)) return null
    return { expiresAt, daysLeft: L.logins.daysLeft(expiresAt, now), state: L.logins.stateOf(expiresAt, now) }
  }

  pinningOf(L, name, now) {
    let i = null
    try { i = L.logins.info(this.root, name, now) } catch {  }
    if (!i) return null
    return { expiresAt: i.expiresAt || null, daysLeft: i.daysLeft, state: i.state }
  }

  usesPinning(name) {
    const L = this.lib()
    if (!L) return false
    try {
      if (L.logins.info(this.root, name)) return true
      if (L.chatpins.read(this.root).some((p) => p && p.name === name)) return true
      return Object.values(L.store.getPins(this.root) || {}).includes(name)
    } catch { return false }
  }

  readState() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (isObj(j)) return j
    } catch {  }
    return { v: 1, done: {}, snoozed: {} }
  }

  writeState(s) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  async remind(accounts, now) {
    const L = this.lib()
    if (!L || this.reminding || !Array.isArray(accounts)) return []
    this.reminding = true
    try {
      const t = now || Date.now()
      const list = accounts.filter((a) => a && a.logins).map((a) => ({
        name: a.name,
        main: a.logins.main ? { expiresAt: a.logins.main.expiresAt } : null,
        pinning: a.logins.pinning && a.logins.pinning.expiresAt ? { expiresAt: a.logins.pinning.expiresAt } : null,
      }))
      const state = this.readState()
      let due = []
      try { due = L.logins.dueReminders({ now: t, accounts: list, state }) || [] } catch (e) { this.log('login reminders: ' + (e && e.message)); return [] }
      if (!due.length) return []
      const sent = []
      for (const r of due) {
        const devices = this.push.devices().filter((d) => d.prefs.logins)
        const payload = reminderText(r, this.labelOf(r.name))
        let delivered = 0
        for (const d of devices) if (await this.push.notify(d.id, payload, r.kind !== '3-days')) delivered++
        const login = r.key.split('|').slice(0, 3).join('|')
        if (delivered) {
          state.done = Object.assign({}, state.done, { [r.key]: t })
          sent.push(Object.assign({ delivered }, r, payload))
          this.log('reminded ' + delivered + ' device(s): ' + r.name + '\'s ' + r.which + ' login, ' + r.kind)
        } else if (!devices.length) {
          state.snoozed = Object.assign({}, state.snoozed, { [login]: t + DAY })
        }
      }
      this.writeState(prune(state, t))
      return sent
    } finally {
      this.reminding = false
    }
  }
}

function prune(s, now) {
  const old = (k) => { const end = Number(String(k).split('|')[2]); return Number.isFinite(end) && end < now - 30 * DAY }
  const done = {}
  const snoozed = {}
  for (const [k, v] of Object.entries(isObj(s.done) ? s.done : {})) if (!old(k)) done[k] = v
  for (const [k, v] of Object.entries(isObj(s.snoozed) ? s.snoozed : {})) if (!old(k) && v > now) snoozed[k] = v
  return { v: 1, done, snoozed }
}

function reminderText(r, label) {
  const which = r.which === 'main' ? 'main login' : 'pinning login'
  const title = r.kind === '3-days' ? label + '\'s ' + which + ' ends in 3 days'
    : r.kind === 'last-day' ? label + '\'s ' + which + ' ends today'
      : label + '\'s ' + which + ' has ended'
  const body = r.which === 'main'
    ? (r.kind === 'expired' ? 'Sign in again to use this account.' : 'Sign in again before it ends, from Accounts.')
    : (r.kind === 'expired' ? 'Pinned chats use the active account until you add a new pinning login.' : 'Add a new pinning login before it ends, from Accounts.')
  return { title, body, tag: 'login:' + r.name + ':' + r.which, url: '/#accounts=' + encodeURIComponent(r.name) }
}

module.exports = { Logins, reminderText }
