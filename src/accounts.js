const fs = require('fs')
const os = require('os')
const path = require('path')

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/

function validName(name, platform) {
  if (typeof name !== 'string' || !NAME.test(name) || /\.settings$/i.test(name)) return false
  return !((platform || process.platform) === 'win32' && name.endsWith('.'))
}
const AUTO_MODES = ['ask', 'wait', 'switch', 'off']
const AUTO_PICKS = ['room', 'order']
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const HOUR = 3600 * 1000
const SETTINGS_MAX = 65536

class Accounts {
  constructor(opts) {
    const o = opts || {}
    this.home = o.home || os.homedir()
    this.switcherRoot = o.switcherRoot || process.env.CLAUDE_SWITCHER_ROOT || path.join(this.home, '.claude-switcher')
    this.loginsLib = o.loginsLib || null
    this.jsonCache = new Map()
  }

  readJson(file) {
    let st
    try { st = fs.statSync(file) } catch { return null }
    const hit = this.jsonCache.get(file)
    if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) return hit.value
    let value = null
    try { value = JSON.parse(fs.readFileSync(file, 'utf8')) } catch {  return hit ? hit.value : null }
    this.jsonCache.set(file, { mtimeMs: st.mtimeMs, size: st.size, value })
    return value
  }

  registry() {
    const r = this.readJson(path.join(this.switcherRoot, 'registry.json'))
    return isObj(r) ? r : {}
  }

  validName(name) {
    const L = this.loginsLib ? this.loginsLib() : null
    const theirs = L && L.store && typeof L.store.validName === 'function' ? L.store.validName : null
    return validName(name) && (!theirs || !!theirs(name))
  }

  isSaved(name) {
    return this.validName(name) && fs.existsSync(path.join(this.switcherRoot, 'profiles', name + '.enc'))
  }

  displayOf(name, reg) {
    const r = reg || this.registry()
    const a = (Array.isArray(r.accounts) ? r.accounts : []).find((x) => x && x.name === name) || {}
    const d = isObj(r.display) && isObj(r.display[name]) ? r.display[name] : {}
    return { label: a.label || d.label || name, icon: a.icon || d.icon || null, color: a.color || d.color || null }
  }

  labelOf(name, reg) { return this.displayOf(name, reg).label }

  saved() {
    let files = []
    try { files = fs.readdirSync(path.join(this.switcherRoot, 'profiles')) } catch { return [] }
    return files.filter((f) => f.endsWith('.enc')).map((f) => f.slice(0, -4)).filter((n) => this.validName(n)).sort()
      .map((name) => {
        const meta = this.readJson(path.join(this.switcherRoot, 'profiles', name + '.meta.json'))
        return Object.assign({}, isObj(meta) ? meta : {}, { name })
      })
  }

  identity() {
    const j = this.readJson(path.join(this.home, '.claude.json'))
    const o = isObj(j) && isObj(j.oauthAccount) ? j.oauthAccount : null
    return o ? { accountUuid: o.accountUuid || null, email: o.emailAddress || null, org: o.organizationName || null } : null
  }

  liveName(saved) {
    const id = this.identity()
    if (!id) return null
    const metas = saved || this.saved()
    const newest = (list) => list.slice().sort((a, b) => at(b) - at(a) || a.name.localeCompare(b.name))[0].name
    const at = (m) => Math.max(Date.parse(m.renewedAt) || 0, Date.parse(m.capturedAt) || 0)
    if (id.accountUuid) {
      const byId = metas.filter((m) => m.accountUuid === id.accountUuid)
      if (byId.length) return newest(byId)
    }
    const email = (id.email || '').toLowerCase()
    const byEmail = metas.filter((m) => !(m.accountUuid && id.accountUuid) && email && (m.email || '').toLowerCase() === email)
    if (byEmail.length && new Set(byEmail.map((m) => m.org || '')).size === 1) return newest(byEmail)
    return null
  }

  pinningLogin(name, now) {
    if (!this.validName(name)) return null
    const t = now || Date.now()
    const dir = path.join(this.switcherRoot, 'pinning', name)
    let expiresAt = null
    let has = null
    const L = this.loginsLib ? this.loginsLib() : null
    if (L && L.logins && typeof L.logins.wrapperLogin === 'function') {
      try {
        const w = L.logins.wrapperLogin(this.switcherRoot, name)
        if (!w || !w.expiresAt) return null
        expiresAt = w.expiresAt
        if (typeof L.logins.hasLogin === 'function') has = !!L.logins.hasLogin(this.switcherRoot, name)
      } catch { return null }
    } else {
      const m = this.readJson(path.join(this.switcherRoot, 'pinning', name + '.json'))
      if (!isObj(m) || isObj(m.foreign) || m.retired) return null
      if (typeof m.expiresAt !== 'number' || !(m.expiresAt > 0)) return null
      expiresAt = m.expiresAt
    }
    if (has === null && process.platform !== 'darwin') has = fs.existsSync(path.join(dir, '.credentials.json'))
    const left = expiresAt - t
    const why = has === false ? 'missing' : left <= 0 ? 'ended' : left <= HOUR ? 'ending' : null
    return { dir, expiresAt, usable: !why, why }
  }

  dirFor(name) {
    const p = this.pinningLogin(name)
    return p && p.usable ? p.dir : null
  }

  settingsFileFor(name) {
    if (!this.validName(name)) return null
    const file = path.join(this.switcherRoot, 'pinning', name + '.settings.json')
    try {
      const st = fs.statSync(file)
      if (!st.isFile() || st.size > SETTINGS_MAX) return null
      return isObj(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))) ? file : null
    } catch { return null }
  }

  list() {
    const reg = this.registry()
    const saved = this.saved()
    const liveName = this.liveName(saved)
    const live = liveName ? { name: liveName, label: this.labelOf(liveName, reg) } : null
    const others = []
    const needPinning = []
    for (const m of saved) {
      if (m.name === liveName) continue
      const p = this.pinningLogin(m.name)
      const entry = { name: m.name, label: this.labelOf(m.name, reg) }
      if (p && p.usable) others.push(entry)
      else needPinning.push(Object.assign(entry, { why: p ? p.why : 'none' }))
    }
    const byLabel = (x, y) => x.label.localeCompare(y.label)
    return { live, others: others.sort(byLabel), needPinning: needPinning.sort(byLabel) }
  }

  loginExpiryOf(meta, live) {
    const uuid = typeof meta.accountUuid === 'string' ? meta.accountUuid.replace(/[^A-Za-z0-9_.-]/g, '') : null
    const shared = live && uuid ? this.readJson(path.join(this.switcherRoot, 'usage', uuid + '.json')) : null
    if (isObj(shared) && typeof shared.loginExpiresAt === 'number') return shared.loginExpiresAt
    return typeof meta.loginExpiresAt === 'number' ? meta.loginExpiresAt : null
  }

  usageOf(meta, live) {
    const uuid = typeof meta.accountUuid === 'string' ? meta.accountUuid.replace(/[^A-Za-z0-9_.-]/g, '') : null
    const found = []
    if (uuid) found.push(this.readJson(path.join(this.switcherRoot, 'usage', uuid + '.json')))
    if (live) {
      const j = this.readJson(path.join(this.home, '.claude.json'))
      const c = isObj(j) && isObj(j.cachedUsageUtilization) ? j.cachedUsageUtilization : null
      const who = isObj(j) && isObj(j.oauthAccount) ? j.oauthAccount.accountUuid : null
      if (c && (!uuid || !who || who === uuid)) found.push(c)
    }
    const best = found.filter((c) => isObj(c) && isObj(c.utilization)).sort((a, b) => (b.fetchedAtMs || 0) - (a.fetchedAtMs || 0))[0]
    return best || null
  }

  overview(now) {
    const t = now || Date.now()
    const reg = this.registry()
    const saved = this.saved()
    const liveName = this.liveName(saved)
    const pins = isObj(reg.pins) ? Object.entries(reg.pins).filter(([, n]) => typeof n === 'string') : []
    const accounts = saved.map((m) => {
      const live = m.name === liveName
      const u = this.usageOf(m, live)
      return Object.assign({ name: m.name }, this.displayOf(m.name, reg), {
        email: m.email || null,
        org: m.org || null,
        plan: planName(m.plan),
        loginExpiresAt: this.loginExpiryOf(m, live),
        live,
        needsLogin: !!m.needsLogin,
        pinningLogin: !live && !!this.dirFor(m.name),
        pins: pins.filter(([, n]) => n === m.name).map(([folder]) => folder),
        remote: !(isObj(reg.remote) && reg.remote[m.name] === 'off'),
        artifacts: !(isObj(reg.artifacts) && reg.artifacts[m.name] === 'off'),
        keepAlive: isObj(reg.keepAlive) && reg.keepAlive[m.name] === 'on',
      }, limitsOf(u, t))
    }).sort((a, b) => (b.live - a.live) || a.label.localeCompare(b.label))
    const id = this.identity()
    return { accounts, liveSaved: !!liveName, liveEmail: liveName ? null : (id && id.email) || null, autoContinue: autoContinueOf(reg) }
  }
}

function autoContinueOf(reg) {
  const a = isObj(reg.autoContinue) ? reg.autoContinue : {}
  return {
    mode: AUTO_MODES.includes(a.mode) ? a.mode : 'ask',
    pick: AUTO_PICKS.includes(a.pick) ? a.pick : 'room',
    order: Array.isArray(a.order) ? a.order.filter((n) => typeof n === 'string' && validName(n)) : [],
    early: Number.isInteger(a.early) && a.early >= 50 && a.early <= 90 ? a.early : null,
  }
}

function effective(limit, now) {
  if (!isObj(limit) || typeof limit.percent !== 'number') return null
  const at = limit.resets_at ? Date.parse(limit.resets_at) : NaN
  if (!Number.isNaN(at) && at <= now) return { percent: 0, resetsAt: null }
  return { percent: Math.round(limit.percent), resetsAt: limit.resets_at || null }
}

function planName(plan) {
  if (typeof plan !== 'string' || !plan) return null
  if (plan === 'Max 20x') return 'Ultra'
  if (/^Team \d+x$/.test(plan)) return 'Team Max'
  return plan.replace(/ \d+x$/, '')
}

function limitsOf(cached, now) {
  const u = cached && cached.utilization
  const limits = isObj(u) && Array.isArray(u.limits) ? u.limits : []
  const scoped = limits.filter((l) => l && l.kind === 'weekly_scoped').sort((a, b) => (b.percent || 0) - (a.percent || 0))[0]
  const model = scoped && scoped.scope && scoped.scope.model && scoped.scope.model.display_name
  const extra = isObj(u) && isObj(u.extra_usage) && u.extra_usage.is_enabled ? u.extra_usage : null
  const dp = extra && typeof extra.decimal_places === 'number' ? extra.decimal_places : 2
  return {
    session: effective(limits.find((l) => l && l.kind === 'session'), now),
    noSession: limits.length > 0 && !limits.some((l) => l && l.kind === 'session') && limits.some((l) => l && l.kind === 'weekly_all'),
    weekly: effective(limits.find((l) => l && l.kind === 'weekly_all'), now),
    scoped: scoped && effective(scoped, now) ? Object.assign({ model: model || 'Model' }, effective(scoped, now)) : null,
    extra: extra ? { used: extra.used_credits / Math.pow(10, dp), limit: extra.monthly_limit / Math.pow(10, dp), currency: extra.currency || 'USD' } : null,
    fetchedAt: (cached && cached.fetchedAtMs) || null,
  }
}

module.exports = { Accounts, limitsOf, validName }
