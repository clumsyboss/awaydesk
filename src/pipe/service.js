const EventEmitter = require('events')
const fs = require('fs')
const path = require('path')
const tls = require('tls')
const { readJsonFile, writeJsonFile } = require('../jsonfile')
const { loadIdentity, labelHash, LABEL_RE } = require('./identity')
const { PipeClient, innerTls, parseRelay } = require('./client')
const issuer = require('./issuer')
const { Watch, publicSearch } = require('./watch')
const { caaWanted, caaNone, caaReadBack, publicDoh } = require('./caa')
const { cloudflare } = require('./dns-cloudflare')
const SV = () => require('./svc')

const DOWN_MS = 5 * 60 * 1000
const RENEW_WARN_MS = 10 * 24 * 60 * 60 * 1000
const APPS_SPREAD_MS = 7 * 24 * 60 * 60 * 1000
const APPS_HOLD_MS = 7 * 24 * 60 * 60 * 1000
const LABEL_CONFIRM_MS = 15 * 1000
const CAA_UNCHECKED_MS =24 * 60 * 60 * 1000
const LABEL_RECENT_MS = 30 * 1000
const LABEL_BACK = {
  sure: 'The address could not be changed; the previous address is still in use. Reset it again.',
  unsure: 'The address could not be changed, and this PC can’t tell which earlier address the relay kept, so Remote access may not work. Reset it again.',
}

function files(dir) {
  const f = (n) => path.join(dir, n)
  return {
    dir, config: f('config.json'), state: f('state.json'), token: f('dns-token'),
    account: f('acme-account.pem'), key: f('tls-key.pem'), cert: f('tls-cert.pem'),
  }
}
const readText = (file) => { try { return fs.readFileSync(file, 'utf8') } catch { return null } }
function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, text, { mode: 0o600 })
  fs.renameSync(tmp, file)
}
const readConfig = (dir) => readJsonFile(files(dir).config, null)
const writeConfig = (dir, c) => writeJsonFile(files(dir).config, c)
const readState = (dir) => readJsonFile(files(dir).state, null) || { certs: [] }
const writeState = (dir, s) => writeJsonFile(files(dir).state, s)

function clearCaaWarning(st, oneService) {
  st.caaWrong = false
  st.caaWarned = null
  st.caaWarnedSets = []
  st.caaFailedSince = null
  st.caaFailTold = false
  if (st.watch && st.watch.caa === 'wrong') { st.watch.caa = 'ok'; st.watch.caaOne = !!oneService }
  return st
}

function hostsOf(config, pcid) {
  if (!config || !LABEL_RE.test(String(config.label || '')) || !config.domain || !config.relay) return null
  const relay = parseRelay(config.relay)
  const name = config.label + '.' + pcid + '.' + config.domain
  return { name, address: name + (relay.port === 443 ? '' : ':' + relay.port), relay }
}

function dnsFor(dir, config, o) {
  if (!config.dns || config.dns.provider !== 'cloudflare') throw new Error('No DNS provider is set up.')
  return cloudflare({ zoneId: config.dns.zoneId, domain: config.domain, fetch: o && o.fetch, readToken: () => {
    const t = readText(files(dir).token)
    if (!t || !t.trim()) throw new Error('The DNS token is missing. Run npm run pipe:setup again.')
    return t.trim()
  } })
}

const issuerOf = (pem) => { try { return new (require('crypto').X509Certificate)(String(pem)).issuer } catch { return null } }

function knownOf(st, service) {
  const certs = (st && st.certs) || []
  return { pairs: certs.filter((c) => c.issuer).map((c) => ({ serial: c.serial, issuer: c.issuer })),
    serials: service ? [] : certs.filter((c) => !c.issuer).map((c) => c.serial), sha256s: certs.map((c) => c.sha256) }
}

async function obtainCertificate(dir, config, pcid, services, log) {
  const F = files(dir)
  const s = services || {}
  const r = await (s.issue || issuer.issue)({
    directoryUrl: config.acme.directory, accountKey: readText(F.account), accountUrl: config.acme.accountUrl || undefined,
    certKey: readText(F.key), name: '*.' + pcid + '.' + config.domain,
    dns: s.dns ? s.dns(config) : dnsFor(dir, config), txtWait: s.txtWait, makeClient: s.makeClient, log,
  })
  writeText(F.cert, r.cert)
  const st = readState(dir)
  st.certs = (st.certs || []).concat([{ serial: r.serial, sha256: r.sha256, issuer: issuerOf(r.cert), notBefore: r.notBefore, notAfter: r.notAfter, at: Date.now() }]).slice(-50)
  st.renewal = { lastOk: Date.now(), failedAt: null, error: null, cleanupFailed: !!r.cleanupFailed }
  writeState(dir, st)
  return r
}

function phoneHandler(handOff, app, phones, seen) {
  return (sock, rest, peer) => {
    const t = handOff(sock, rest, peer)
    if (seen) { seen(); t.once('close', seen) }
    if (phones) { phones.add(t); t.once('close', () => phones.delete(t)) }
    if (app && typeof app.admitPipe === 'function') app.admitPipe(t, peer.address)
  }
}

const DENIED = {
  'unknown-pc': 'The relay doesn’t know this PC. Run npm run pipe:setup again with a new enrolment code.',
  blocked: 'The relay has blocked this PC.',
  'bad-proof': 'The relay didn’t accept this PC’s key.',
  version: 'The relay speaks another version. Update the Hub.',
}

class PipeService extends EventEmitter {
  constructor(o) {
    super()
    this.o = o
    this.dir = o.dir
    this.s = o.services || {}
    this.t = this.s.timers || { setTimeout, clearTimeout, now: () => Date.now() }
    this.log = o.log || (() => {})
    this.notify = o.notify || (() => {})
    this.client = null
    this.ctx = null
    this.config = null
    this.identity = null
    this.downTimer = null
    this.notifiedDown = false
    this.apps = o.apps || null
    if (this.apps) { this.apps.client = () => this.client; this.apps.appsDomain = () => this.appsInUse() }
    this.handOff = innerTls({ context: () => this.ctx, accepts: (name) => this.accepts(name), accept: (t, peer) => this.o.app.acceptPipe(t, { address: peer.address, servername: t.servername }) })
    this.renewal = new issuer.Renewal({ timers: this.s.timers, info: () => this.renewInfo(), renew: () => this.renew(), log: (s) => this.log(s), onResult: (ok, e) => this.renewed(ok, e) })
    this.watch = null
    this.phones = new Set()
    this.hostSet = false
    this.waits = new Set()
  }

  reload() {
    const F = files(this.dir)
    let config = readConfig(this.dir)
    let identity = null
    try { identity = loadIdentity(this.dir) } catch (e) { this.log('pipe: ' + e.message) }
    let hosts = null
    try { hosts = config && identity ? hostsOf(config, identity.pcid) : null } catch { hosts = null }
    const key = readText(F.key)
    const cert = readText(F.cert)
    this.problem = null
    if (cert && key) {
      try {
        const info = issuer.certInfo(cert)
        if (!this.certPem || this.certPem !== cert) {
          this.ctx = tls.createSecureContext({ key, cert, minVersion: 'TLSv1.2' })
          this.certPem = cert
          this.certInfo = info
        }
      } catch (e) { this.problem = 'The certificate files can’t be read.'; this.ctx = null; this.certInfo = null; this.certPem = null }
    } else { this.ctx = null; this.certInfo = null; this.certPem = null }
    const on = !!(config && config.enabled && identity && hosts && this.ctx)
    const wasOn = !!this.client
    const relayChanged = wasOn && on && (this.config.relay !== config.relay || this.identity.pcid !== identity.pcid)
    this.config = config
    this.identity = identity
    const oldHosts = this.hosts
    this.hosts = hosts
    if (!on || relayChanged) this.off()
    if (on) {
      if (!oldHosts || oldHosts.address !== hosts.address || !this.client) { this.o.app.setPipeHost(hosts.address); this.hostSet = true }
      if (this.client) {
        if (oldHosts && oldHosts.name !== hosts.name) {
          if (this.quietLabel) this.client.labelHash = labelHash(config.label)
          else this.sendLabel(oldHosts.name.split('.')[0])
        }
      } else this.startClient()
      this.renewal.start()
      if (this.isService() && !this.passTimer) this.planPass()
      if (!this.watch) {
        this.watch = new Watch({ name: identity.pcid + '.' + config.domain, names: () => { const a = this.appsOffered(); return [identity.pcid + '.' + config.domain].concat(a ? [identity.pcid + '.' + a] : []) },
          search: this.s.search || publicSearch(), timers: this.s.timers,
          known: () => knownOf(readState(this.dir), this.isService()),
          caa: this.caaCheck(), onResult: (r) => { if (!this.isService() || this.live()) this.watched(r) } })
        this.watch.start(this.s.watchFirstMs)
      }
    }
    if (this.isService() || this.regTimer) this.planRegistration()
    if (on) this.appsRecheck()
    this.changed()
    return on
  }

  accepts(name) {
    if (!this.hosts) return false
    return name === this.hosts.name || (!!this.apps && this.apps.has(name))
  }

  appsOffered() {
    if (!this.isService() || !this.config) return null
    return SV().appsDomainOf((readState(this.dir).service || {}).info, this.config.domain)
  }

  appsInUse() {
    const s = this.client && this.client.session
    if (!s || !s.appsDomain || !this.identity || !this.certInfo) return null
    const apps = this.appsOffered()
    if (!apps || s.appsDomain !== apps) return null
    return this.certInfo.names.includes('*.' + this.identity.pcid + '.' + apps) ? apps : null
  }

  askNames() {
    const st = readState(this.dir).service || {}
    const now = this.t.now()
    const held = Number.isFinite(st.appsHeldUntil) && now < st.appsHeldUntil && st.appsHeldUntil - now <= APPS_HOLD_MS
    const late = !!this.certInfo && this.certInfo.notAfter - now < RENEW_WARN_MS
    const apps = held || late ? null : this.appsOffered()
    return SV().certNames(this.identity.pcid, this.config.domain, apps)
  }

  renewInfo() {
    const info = this.certInfo
    if (!info || !this.isService() || !this.identity || !this.config) return info
    const want = this.askNames()
    const st = readState(this.dir).service || {}
    const now = this.t.now()
    if (want.length < 2 || want.every((n) => info.names.includes(n))) {
      if (st.appsAskAt != null) this.setService((x) => { delete x.appsAskAt })
      const offered = this.appsOffered()
      const lacks = !!offered && !info.names.includes('*.' + this.identity.pcid + '.' + offered)
      if (lacks && Number.isFinite(st.appsHeldUntil) && st.appsHeldUntil > now && st.appsHeldUntil - now <= APPS_HOLD_MS) return Object.assign({}, info, { renewAt: Math.min(info.renewAt, st.appsHeldUntil) })
      return info
    }
    let at = st.appsAskAt
    if (Number.isFinite(at) && at - now > APPS_SPREAD_MS) at = null
    if (!Number.isFinite(at)) {
      at = this.t.now() + Math.floor((this.s.random || Math.random)() * APPS_SPREAD_MS)
      this.setService((x) => { x.appsAskAt = at })
    }
    return Object.assign({}, info, { renewAt: Math.min(info.renewAt, at) })
  }

  appsRecheck() {
    if (!this.identity || !this.config || !this.client || !this.client.session) return
    const apps = this.appsInUse()
    if (apps !== (this.appsWas || null)) this.log(apps ? 'pipe: shared pages now open under the second domain' : 'pipe: shared pages open under the Remote access address again')
    this.appsWas = apps
    if (this.apps && typeof this.apps.keepUnder === 'function') this.apps.keepUnder('.' + this.identity.pcid + '.' + (apps || this.config.domain))
  }

  startClient() {
    const c = new PipeClient({
      relay: this.config.relay, identity: this.identity, labelHash: labelHash(this.config.label), clientName: 'remote-cc-hub/' + (this.o.version || '0'),
      appHashes: this.apps ? this.apps.hashes(true) : [],
      onPhone: phoneHandler(this.handOff, this.o.app, this.phones, () => { this.lastPhoneAt = this.t.now() }),
      pass: this.isService() ? SV().readPass(this.dir) : null,
      ca: this.s.ca, lookup: this.s.lookup, timers: this.s.timers, WebSocket: this.s.WebSocket,
    })
    c.on('state', (state, detail) => this.clientState(state, detail))
    c.on('log', (s) => this.log(s))
    c.on('ready', (session) => {
      if (!this.config || !LABEL_RE.test(String(this.config.label || ''))) return
      if (session && session.labelHash === labelHash(this.config.label)) {
        if (this.labelTimer) { this.t.clearTimeout(this.labelTimer); this.labelTimer = null }
        this.confirmLabel()
      } else this.sendLabel(null)
      this.appsRecheck()
    })
    c.on('apps-over', (limit) => { if (this.apps && typeof this.apps.over === 'function') this.apps.over(limit) })
    c.on('notice', (code) => {
      if (code === 'limit-label') { this.labelRefused(); return }
      if (code === 'pass' && this.isService()) { this.passEnded(); return }
      this.log('pipe: the relay says a limit was hit (' + code + ')')
      if (code === 'limit-bytes' && this.isService()) this.limitBytes()
    })
    this.client = c
    this.downSince = this.t.now()
    this.armDown()
    c.start()
  }

  off() {
    if (this.client) { this.client.removeAllListeners(); this.client.stop({ bye: true }); this.client = null }
    if (this.hostSet) { this.o.app.setPipeHost(null); this.hostSet = false }
    this.renewal.stop()
    if (this.watch) { this.watch.stop(); this.watch = null }
    if (this.passTimer) { this.t.clearTimeout(this.passTimer); this.passTimer = null }
    if (this.passRetry) { this.t.clearTimeout(this.passRetry); this.passRetry = null }
    if (this.downTimer) { this.t.clearTimeout(this.downTimer); this.downTimer = null }
    if (this.labelTimer) { this.t.clearTimeout(this.labelTimer); this.labelTimer = null }
    if (this.resignTimer) { this.t.clearTimeout(this.resignTimer); this.resignTimer = null }
    for (const w of this.waits) { this.t.clearTimeout(w.timer); w.resolve() }
    this.waits.clear()
    this.downSince = null
    this.notifiedDown = false
  }

  armDown() {
    if (this.downTimer) this.t.clearTimeout(this.downTimer)
    this.downTimer = this.t.setTimeout(() => {
      this.downTimer = null
      if (!this.client || this.client.state === 'online' || this.notifiedDown) return
      this.notifiedDown = true
      this.log('pipe: the relay has been unreachable for 5 minutes')
      this.notify({ title: 'Awaydesk', body: 'Remote access is down: this PC hasn’t reached the relay for 5 minutes. It keeps trying.', tag: 'pipe-down', url: '/' })
      this.changed()
    }, DOWN_MS)
    if (this.downTimer && this.downTimer.unref) this.downTimer.unref()
  }

  clientState(state, detail) {
    if (state === 'online') {
      if (this.downTimer) { this.t.clearTimeout(this.downTimer); this.downTimer = null }
      this.downSince = null
      if (this.notifiedDown) {
        this.notifiedDown = false
        this.notify({ title: 'Awaydesk', body: 'Remote access is back.', tag: 'pipe-down', url: '/' })
      }
    } else if (this.downSince == null) {
      this.downSince = this.t.now()
      this.armDown()
    }
    if (state === 'denied') this.log('pipe: refused by the relay (' + (detail && detail.code) + ')')
    if (this.isService()) {
      if (state === 'online') { this.passDenials = 0; this.passProblem = false; this.planResign() }
      if (state === 'online' && this.regDone) { this.regDone = false; this.notify({ title: 'Awaydesk', body: SV().FINISHED, tag: 'pipe-service', url: '/' }) }
      if (state === 'denied' && detail && detail.code === 'pass') this.passDenied()
    }
    this.changed()
  }

  async renew() {
    if (this.isService()) return this.renewService()
    const r = await obtainCertificate(this.dir, this.config, this.identity.pcid, this.s, (s) => this.log(s))
    this.reload()
    this.log('pipe: certificate renewed, valid until ' + new Date(r.notAfter).toISOString().slice(0, 10))
    return r
  }

  renewed(ok, e) {
    if (ok) { this.changed(); return }
    const msg = String((e && e.message) || e).slice(0, 300)
    this.log('pipe: certificate renewal failed: ' + msg)
    const st = readState(this.dir)
    st.renewal = Object.assign({}, st.renewal, { failedAt: this.t.now(), error: msg })
    writeState(this.dir, st)
    const left = this.certInfo ? this.certInfo.notAfter - this.t.now() : 0
    if (left < RENEW_WARN_MS) {
      const days = Math.max(0, Math.floor(left / (24 * 60 * 60 * 1000)))
      this.notify({ title: 'Awaydesk', body: 'Remote access: the certificate could not be renewed and ends in ' + days + ' day' + (days === 1 ? '' : 's') + '. It tries again daily.', tag: 'pipe-renew', url: '/' })
    }
    this.changed()
  }

  caaCheck() {
    const pub = this.s.publicDns || (this.s.search ? null : publicDoh())
    if (!pub) return null
    if (this.isService()) return () => {
      const info = (readState(this.dir).service || {}).info
      if (!info || !info.caa) throw new Error('no /v1/info answer kept')
      return caaReadBack(pub, SV().caaWantFromInfo(this.config.domain, this.identity.pcid, info))
    }
    return () => caaReadBack(pub, Object.assign(caaWanted(this.config.domain, this.config.acme && this.config.acme.accountUrl), caaNone(this.config.domain, this.identity.pcid)))
  }

  watched(r) {
    if (this.isService() && r.caa && r.caa.state === 'wrong' && !r.rechecked) { this.recheckCaa(r); return }
    const st = readState(this.dir)
    const now = this.t.now()
    st.watch = { at: r.at, ok: r.ok, unknown: r.unknown.slice(0, 20), unknownCount: r.unknown.length, error: r.error || null, caa: r.caa ? r.caa.state : null,
      caaOne: r.caa && r.caa.state === 'failed' ? !!(st.watch && st.watch.caaOne) : !!(r.caa && r.caa.oneService) }
    const caa = r.caa ? r.caa.state : null
    if (caa === 'wrong') {
      st.caaWrong = true
      this.log('pipe: certificate watch: the CAA records are not exactly this PC’s: ' + r.caa.show)
      const known = new Set(Array.isArray(st.caaWarnedSets) ? st.caaWarnedSets : [])
      const sets = Array.isArray(r.caa.wrongSets) ? r.caa.wrongSets : []
      const fresh = sets.length ? sets.some((x) => !known.has(x)) : st.caaWarned !== r.caa.digest
      if (fresh && st.caaWarned !== r.caa.digest) {
        this.notify({ title: 'Awaydesk', body: 'Warning: the DNS records that say who may issue certificates for your Remote access address have changed. Check Settings, Remote access.', tag: 'pipe-caa', url: '/' })
      }
      st.caaWarned = r.caa.digest
      st.caaWarnedSets = [...known, ...sets.filter((x) => !known.has(x))].slice(-50)
    } else if (caa === 'ok') { clearCaaWarning(st) }
    if (caa === 'failed') {
      if (!Number.isFinite(st.caaFailedSince) || now < st.caaFailedSince) st.caaFailedSince = now
      if (now - st.caaFailedSince >= CAA_UNCHECKED_MS && !st.caaFailTold) {
        st.caaFailTold = true
        this.log('pipe: certificate watch: the CAA records could not be checked for a day')
        this.notify({ title: 'Awaydesk', body: 'Remote access: the DNS records that say who may issue certificates for your address could not be checked for a day. Check Settings, Remote access.', tag: 'pipe-caa-unchecked', url: '/' })
      }
    } else if (caa) { st.caaFailedSince = null; st.caaFailTold = false }
    const told = new Set(st.warned || [])
    const fresh = r.unknown.filter((u) => !told.has(u.serial || u.sha256))
    if (r.ok) this.log('pipe: certificate watch: ' + (r.unknown.length ? r.unknown.length + ' unknown certificate(s)' : 'nothing unknown'))
    else this.log('pipe: certificate watch failed: ' + r.error)
    if (fresh.length) {
      st.warned = [...told, ...fresh.map((u) => u.serial || u.sha256)].slice(-100)
      this.notify({ title: 'Awaydesk', body: 'Warning: a certificate for your Remote access address appeared in the public logs that this PC did not ask for. Check Settings, Remote access.', tag: 'pipe-cert', url: '/' })
    }
    writeState(this.dir, st)
    this.changed()
  }

  status() {
    const c = this.config
    const st = readState(this.dir)
    const setUp = !!(c && this.identity && this.hosts && this.certPem)
    const on = !!(c && c.enabled)
    let state = 'off'
    let problem = null
    const cs = this.client && this.client.state
    if (on && !setUp) { state = 'problem'; problem = this.problem || 'Remote access isn’t fully set up. Run npm run pipe:setup on the PC.' } else if (on && cs === 'online') state = 'on'
    else if (on && cs === 'denied') { state = 'problem'; problem = DENIED[this.client.detail && this.client.detail.code] || 'The relay refused this PC.' } else if (on && this.notifiedDown) { state = 'problem'; problem = 'This PC can’t reach the relay. It keeps trying.' } else if (on) state = 'connecting'
    const w = st.watch || null
    const unknown = w ? (Number.isInteger(w.unknownCount) ? w.unknownCount : Array.isArray(w.unknown) ? w.unknown.length : 0) : 0
    const caaWrong = !!(w && w.caa === 'wrong') || st.caaWrong === true
    const caaUncheckedSince = Number.isFinite(st.caaFailedSince) && this.t.now() - st.caaFailedSince >= CAA_UNCHECKED_MS ? st.caaFailedSince : null
    const renewalFailed = !!(st.renewal && st.renewal.failedAt && (!st.renewal.lastOk || st.renewal.failedAt > st.renewal.lastOk))
    const sv = this.isService() ? (st.service || {}) : null
    let warning = null
    const certWarn = sv ? this.certRefusedWarning() : null
    if (sv) {
      const text = this.svcSentence()
      const relayCode = cs === 'denied' && this.client.detail ? this.client.detail.code : null
      const finalRefusal = !!text && ['blocked', 'closed', 'invite-needed', 'invite-bad'].includes((sv.lastError || {}).code)
      if (on && relayCode === 'blocked') { state = 'problem'; problem = SV().sentence('blocked') } else if (on && !finalRefusal && (this.passProblem || relayCode === 'pass')) { state = 'problem'; problem = 'The relay did not take this PC’s pass. Your PC tries again every hour by itself.' } else if (text) { if (state !== 'off') state = 'problem'; problem = text }
      if (this.regWaiting() && !text) { if (on) state = 'problem'; problem = SV().QUEUED }
      if (on && this.certInfo && this.certInfo.notAfter <= this.t.now() && relayCode !== 'blocked') { state = 'problem'; problem = SV().endedLine(this.certInfo.notAfter) }
      if (sv.infoMismatch) warning = 'The Awaydesk (beta) service named another domain or relay than the one built into this Hub, so this PC kept what it had. Do not use Remote access until this is explained.'
    }
    const out = {
      setUp, on, state, problem,
      host: this.hosts ? '••••••.' + this.hosts.address.split('.').slice(1).join('.') : null,
      phoneAddress: this.hosts ? '••••••' + this.hosts.address.slice(this.hosts.address.indexOf('.')) : null,
      cert: this.certInfo ? { expiresAt: this.certInfo.notAfter, renewAt: this.certInfo.renewAt, renewalFailed } : null,
      pagesSeparate: !!this.appsInUse(),
      watch: w ? { checkedAt: w.at, ok: !!w.ok, unknown, caa: w.caa || null, caaUncheckedSince, caaOneService: !!w.caaOne && w.caa !== 'wrong' && !caaWrong, caaWrong } : null,
      addressNotChanged: st.labelBack && typeof st.labelBack === 'object' ? (st.labelBack.unsure ? LABEL_BACK.unsure : LABEL_BACK.sure) : null,
      warning: warning || (unknown ? 'A certificate for this PC’s address appeared in the public logs that this PC did not ask for. If you didn’t set up Remote access again elsewhere, someone may control your DNS: turn Remote access off and check your DNS account.'
        : caaWrong ? 'The CAA records for this PC’s domain are no longer exactly the ones Remote access needs, so another certificate authority, or another way of checking, could issue a certificate for its address. Run npm run pipe:setup on the PC to put them right; if you did not change them, check your DNS account.' : certWarn),
    }
    if (sv) {
      const waiting = this.regWaiting()
      const pass = SV().readPass(this.dir)
      const le = sv.lastError && sv.lastError.code ? sv.lastError : null
      const text = this.svcSentence()
      let kind = 'plain'
      if (sv.infoMismatch) kind = 'mismatch'
      else if (waiting) kind = 'waiting'
      else if (sv.stopped || (cs === 'denied' && this.client.detail && this.client.detail.code === 'blocked')) kind = 'refused'
      else if (certWarn && out.warning === certWarn) kind = 'cert-refused'
      else if (le && le.during === 'renewal' && this.certInfo && this.certInfo.notAfter > this.t.now() && text && problem === text) kind = 'renewal'
      out.service = { domain: c.domain, kind, waiting, nextAskAt: waiting ? sv.retryAt : null, certEnd: this.certInfo ? this.certInfo.notAfter : null, passEnd: pass ? pass.passExp : null,
        relayOn: cs === 'online',
        askTimeInText: waiting && !!text && le.code === 'ceiling',
        lastError: le ? { code: le.code, at: le.at || null, text } : null }
      out.notice = this.limitUntil && this.t.now() < this.limitUntil ? SV().sentence('limit-bytes', { now: this.t.now() }) : null
      out.limitNotice = out.notice !== null
    }
    return out
  }

  changed() { this.emit('change', this.status()) }

  isService() { return !!(this.config && this.config.mode === 'service') }

  issuerClient() {
    const sv = SV()
    return new sv.IssuerClient({ target: sv.serviceTarget({ issuer: this.config.issuer, domain: this.config.domain }), identity: this.identity, dir: this.dir,
      fetch: this.s.issuerFetch, random: this.s.random, now: this.t.now, client: 'remote-cc-hub/' + (this.o.version || '0') })
  }

  wait(ms) {
    return new Promise((resolve) => {
      const w = { resolve }
      w.timer = this.t.setTimeout(() => { this.waits.delete(w); resolve() }, ms)
      if (w.timer && w.timer.unref) w.timer.unref()
      this.waits.add(w)
    })
  }

  live() {
    if (this.closed) return false
    const c = readConfig(this.dir)
    return !!(c && c.mode === 'service' && c.enabled)
  }

  setService(fn) { const st = readState(this.dir); st.service = Object.assign({}, st.service); fn(st.service); writeState(this.dir, st) }

  svcError(code, during, retryAt, stopped) {
    const now = this.t.now()
    this.setService((x) => { x.lastError = code ? { code, at: now, during } : null; x.retryAt = retryAt || null; if (stopped) x.stopped = code })
    const text = code ? this.svcSentence() : null
    if (text && text !== this.svcTold) this.notify({ title: 'Awaydesk', body: text, tag: 'pipe-service', url: '/' })
    this.svcTold = text
    this.changed()
  }

  certRefused(e) {
    const now = this.t.now()
    this.setService((x) => { x.lastError = { code: 'cert-bad', at: now, during: 'renewal' }; x.retryAt = null })
    this.log('pipe: the certificate from the issuer was refused (' + String((e && e.message) || e).slice(0, 200) + '); keeping the one this PC has')
    const text = this.certRefusedWarning()
    if (text && text !== this.svcTold) this.notify({ title: 'Awaydesk', body: text, tag: 'pipe-service', url: '/' })
    this.svcTold = text
    this.changed()
  }

  certRefusedWarning() {
    const le = (readState(this.dir).service || {}).lastError
    if (!le || le.code !== 'cert-bad' || !this.certInfo || this.certInfo.notAfter <= this.t.now()) return null
    return SV().certRefusedLine(this.certInfo.notAfter)
  }

  svcSentence() {
    const st = readState(this.dir).service || {}
    const e = st.lastError
    if (!e || !e.code) return null
    return SV().sentence(e.code, { at: e.during === 'renewal' ? 'renewal' : 'registration', retryAt: st.retryAt, notAfter: this.certInfo ? this.certInfo.notAfter : null, now: this.t.now(),
      minutes: Number.isFinite(st.clockOffset) ? Math.round(Math.abs(st.clockOffset) / 60000) : null })
  }

  regWaiting() {
    if (!this.isService() || !this.identity || this.ctx) return false
    const st = readState(this.dir).service || {}
    if (!Number.isFinite(st.retryAt) || st.stopped) return false
    return !['own', 'service'].some((m) => fs.existsSync(path.join(this.dir, 'previous-' + m, 'unfinished')))
  }

  planRegistration() {
    if (this.regTimer) { this.t.clearTimeout(this.regTimer); this.regTimer = null }
    if (this.regBusy || !this.live() || !this.regWaiting()) return
    const at = readState(this.dir).service.retryAt
    this.regTimer = this.t.setTimeout(() => { this.regTimer = null; if (this.t.now() < at) this.planRegistration(); else this.registerStep() }, SV().timerMs(at - this.t.now()))
    if (this.regTimer && this.regTimer.unref) this.regTimer.unref()
  }

  async registerStep() {
    if (this.regBusy || !this.live() || !this.regWaiting()) return
    this.regBusy = true
    try { await this.registerOnce() } catch (e) {
      this.log('pipe: the registration could not go on (' + String((e && e.message) || e).slice(0, 200) + ')')
      if (this.live() && this.regWaiting()) this.setService((x) => { x.retryAt = this.t.now() + 60 * 60 * 1000 })
    } finally { this.regBusy = false }
    if (!this.closed) this.planRegistration()
  }

  async registerOnce() {
    const sv = SV()
    const st = readState(this.dir).service || {}
    const c = this.issuerClient()
    const now = this.t.now()
    const attempt = () => { const a = this.regAttempt || 0; this.regAttempt = a + 1; return a }
    let info = st.info
    if (!info) {
      try { info = await c.info() } catch (e) {
        if (!this.live()) return
        if (e.code === 'info-mismatch') { this.infoMismatch(); this.svcError('info-mismatch', 'registration', null); return }
        this.svcError('unreachable', 'registration', this.t.now() + c.waitMs({ own: true }, attempt()))
        return
      }
      if (!this.live()) return
      this.setService((x) => { x.info = info; x.infoAt = this.t.now() })
    }
    const key = readText(files(this.dir).key)
    const name = '*.' + this.identity.pcid + '.' + this.config.domain
    const csr = await sv.makeCsr(key, name)
    if (!this.live()) return
    const op = this.config.registeredAt ? 'cert' : 'register'
    const fields = { csr }
    if (op === 'register') {
      if (st.pendingInvite) fields.invite = st.pendingInvite
      else if (info.registration === 'invite') { this.svcError('invite-needed', 'registration', null); return }
    }
    const r = await c.send(op, fields)
    if (!this.live()) return
    this.setService((x) => { x.lastAsk = now })
    const cfg = readConfig(this.dir)
    if (r.kind === 'ready') {
      if (!cfg.registeredAt) { cfg.registeredAt = now; writeConfig(this.dir, cfg) }
      let got
      try { got = sv.saveReady(this.dir, r.body, key, name, now) } catch (e) {
        this.log('pipe: the certificate from the issuer was refused (' + e.message + ')')
        this.svcError(e.code || 'cert-bad', 'registration', null)
        return
      }
      this.regAttempt = 0
      this.log('pipe: the registration that waited is finished; certificate valid until ' + new Date(got.notAfter).toISOString().slice(0, 10))
      this.regDone = !!cfg.enabled
      this.svcError(null)
      this.reload()
      return
    }
    if (r.kind === 'poll') {
      if (op === 'register') { cfg.registeredAt = now; writeConfig(this.dir, cfg); this.config = cfg }
      this.setService((x) => { x.retryAt = this.t.now() + sv.pollMs(r.retry); x.lastError = null })
      if (this.svcTold !== sv.QUEUED) this.notify({ title: 'Awaydesk', body: sv.QUEUED, tag: 'pipe-service', url: '/' })
      this.svcTold = sv.QUEUED
      this.changed()
      return
    }
    if (r.kind === 'unknown-pc') {
      cfg.registeredAt = null
      writeConfig(this.dir, cfg)
      this.config = cfg
      this.setService((x) => { x.retryAt = this.t.now() + sv.MIN })
      return
    }
    if (r.kind === 'wait') {
      this.svcError(r.code, 'registration', this.t.now() + c.waitMs(r, attempt()))
      return
    }
    if (r.code === 'invite-bad') this.setService((x) => { delete x.pendingInvite })
    if (r.code === 'bad-proof' || r.bug) this.log('pipe: the issuer answered ' + r.code)
    this.svcError(r.code, 'registration', null, true)
  }

  limitBytes() {
    const now = this.t.now()
    const until = SV().nextUtcDay(now)
    if (this.limitUntil === until) return
    this.limitUntil = until
    this.notify({ title: 'Awaydesk', body: SV().sentence('limit-bytes', { now }), tag: 'pipe-limit', url: '/' })
    if (this.limitTimer) this.t.clearTimeout(this.limitTimer)
    this.limitTimer = this.t.setTimeout(() => { this.limitTimer = null; this.changed() }, until - now)
    if (this.limitTimer && this.limitTimer.unref) this.limitTimer.unref()
    this.changed()
  }

  async quiet() {
    const start = this.t.now()
    for (;;) {
      const now = this.t.now()
      const left = this.certInfo ? this.certInfo.notAfter - now : 0
      if (!this.live() || left < RENEW_WARN_MS || now - start >= 3 * 24 * 60 * 60 * 1000) return
      if (this.phones.size === 0 && (this.lastPhoneAt == null || now - this.lastPhoneAt >= 10 * 60 * 1000)) return
      await this.wait(60 * 1000)
    }
  }

  async renewService(register) {
    const sv = SV()
    const st0 = readState(this.dir).service || {}
    if (st0.stopped) throw new Error('stopped after ' + st0.stopped + '; run npm run pipe:setup')
    if (!register) await this.quiet()
    if (!this.isService() || !this.identity) throw new Error('Remote access is off')
    const key = readText(files(this.dir).key)
    let names = this.askNames()
    let csr = await sv.makeCsr(key, names)
    const c = this.issuerClient()
    let op = register ? 'register' : 'cert'
    let attempt = 0
    for (;;) {
      if (!this.live()) return null
      const fields = { csr }
      if (op === 'register') fields.proofCert = readText(files(this.dir).cert)
      if (op === 'register' && !fields.proofCert) throw new Error('no certificate held to prove this PC; run npm run pipe:setup')
      const r = await c.send(op, fields)
      if (!this.live()) return null
      this.setService((x) => { x.lastAsk = this.t.now() })
      if (names.length > 1 && (r.kind === 'stop' || (r.kind === 'wait' && ['ceiling', 'order-failed'].includes(r.code)))) {
        this.log('pipe: the issuer did not give the certificate with the second domain (' + r.code + '); asking for one name')
        this.setService((x) => { x.appsHeldUntil = this.t.now() + APPS_HOLD_MS; delete x.appsAskAt })
        if (op !== 'register' && this.certInfo && this.certInfo.renewAt > this.t.now()) return null
        names = this.askNames()
        csr = await sv.makeCsr(key, names)
        continue
      }
      if (r.kind === 'ready') {
        let info
        try { info = sv.saveReady(this.dir, r.body, key, names, this.t.now()) } catch (e) { if (e.code === 'cert-bad') this.certRefused(e); throw e }
        this.svcError(null)
        this.reload()
        this.planResign()
        this.log('pipe: certificate renewed through the issuer, valid until ' + new Date(info.notAfter).toISOString().slice(0, 10))
        return info
      }
      if (r.kind === 'poll') { await this.wait(sv.pollMs(r.retry)); op = 'cert'; continue }
      if (r.kind === 'unknown-pc') { await this.wait(sv.MIN); op = 'register'; continue }
      if (r.kind === 'wait') {
        const ms = c.waitMs(r, attempt++)
        this.svcError(r.code, 'renewal', this.t.now() + ms)
        await this.wait(ms)
        continue
      }
      this.log('pipe: the issuer refused the renewal (' + r.code + ')')
      this.svcError(r.code, 'renewal', null, true)
      throw new Error('the issuer refused the renewal (' + r.code + ')')
    }
  }

  planPass() {
    if (this.passTimer) this.t.clearTimeout(this.passTimer)
    this.passTimer = this.t.setTimeout(async () => {
      this.passTimer = null
      try { await this.refreshPass(false); await this.refreshInfo() } catch (e) { this.log('pipe: ' + String((e && e.message) || e).slice(0, 200)) }
      if (this.isService() && this.client) this.planPass()
    }, this.s.passEveryMs || 60 * 60 * 1000)
    if (this.passTimer && this.passTimer.unref) this.passTimer.unref()
  }

  async refreshPass(force) {
    const sv = SV()
    const p = sv.readPass(this.dir)
    const now = this.t.now()
    const at = (readState(this.dir).service || {}).passAskAt
    const due = !p || p.passExp - now < 4 * 24 * 60 * 60 * 1000
    const recent = Number.isFinite(at) && now >= at && now - at < 24 * 60 * 60 * 1000
    if ((!force && (!due || recent)) || !this.live()) return false
    this.setService((x) => { x.passAskAt = now })
    const r = await this.issuerClient().send('pass', {})
    if (!this.live()) return false
    if (r.kind === 'ready') {
      sv.savePass(this.dir, r.body)
      if (this.client) this.client.pass = { pass: r.body.pass, passSig: r.body.passSig, passExp: r.body.passExp }
      this.log('pipe: got a new pass from the issuer')
      this.planResign()
      return true
    }
    this.log('pipe: the issuer gave no new pass (' + (r.code || r.kind) + ')')
    if (r.kind === 'stop') this.svcError(r.code, 'pass', null, true)
    if (r.kind === 'unknown-pc') {
      await this.renewService(true)
      const np = sv.readPass(this.dir)
      if (this.client && np) this.client.pass = { pass: np.pass, passSig: np.passSig, passExp: np.passExp }
      if (!force) this.restartClient()
      return true
    }
    return false
  }

  async passDenied() {
    this.passDenials = (this.passDenials || 0) + 1
    if (this.passDenials === 1) {
      try { await this.refreshPass(true) } catch (e) { this.log('pipe: ' + String((e && e.message) || e).slice(0, 200)) }
      this.restartClient()
      return
    }
    this.passProblem = true
    this.log('pipe: the relay refused the pass again; trying every hour')
    if (this.passRetry) this.t.clearTimeout(this.passRetry)
    this.passRetry = this.t.setTimeout(async () => {
      this.passRetry = null
      try { await this.refreshPass(false) } catch (e) { this.log('pipe: ' + String((e && e.message) || e).slice(0, 200)) }
      this.restartClient()
    }, 60 * 60 * 1000)
    if (this.passRetry && this.passRetry.unref) this.passRetry.unref()
    this.changed()
  }

  planResign() {
    if (this.resignTimer) { this.t.clearTimeout(this.resignTimer); this.resignTimer = null }
    const c = this.client
    const used = c && c.state === 'online' && c.session ? c.session.passExp : null
    const held = this.isService() && Number.isInteger(used) ? SV().readPass(this.dir) : null
    const now = this.t.now()
    if (!held || !(held.passExp > used) || held.passExp <= now || !this.live()) return
    const quietAt = this.phones.size ? now + 60 * 1000 : this.lastPhoneAt == null ? now : this.lastPhoneAt + 10 * 60 * 1000
    const at = Math.min(quietAt, used - 24 * 60 * 60 * 1000)
    if (now >= at) {
      this.log('pipe: signing in to the relay again with the newer pass')
      this.restartClient()
      return
    }
    this.resignTimer = this.t.setTimeout(() => { this.resignTimer = null; this.planResign() }, SV().timerMs(at - now))
    if (this.resignTimer && this.resignTimer.unref) this.resignTimer.unref()
  }

  async passEnded() {
    this.log('pipe: the relay ended the session as its pass ran out; signing in again')
    const held = SV().readPass(this.dir)
    if (held && held.passExp > this.t.now()) { if (this.client) this.client.pass = held; return }
    if (this.client) this.client.stop()
    let got = false
    const at = (readState(this.dir).service || {}).passAskAt
    const asked = Number.isFinite(at) && this.t.now() >= at && this.t.now() - at < 60 * 1000
    if (!asked) try { got = await this.refreshPass(true) } catch (e) { this.log('pipe: ' + String((e && e.message) || e).slice(0, 200)) }
    if (!got) this.passDenials = 1
    this.restartClient()
  }

  restartClient() {
    if (!this.config || !this.config.enabled || !this.identity) return
    if (this.client) { this.client.removeAllListeners(); this.client.stop({ bye: true }); this.client = null }
    this.startClient()
  }

  async refreshInfo(force) {
    const st = readState(this.dir).service || {}
    if (!this.live() || (!force && Number.isFinite(st.infoAt) && this.t.now() >= st.infoAt && this.t.now() - st.infoAt < 24 * 60 * 60 * 1000)) return st.info
    let info
    try { info = await this.issuerClient().info() } catch (e) {
      if (!this.live()) throw e
      if (e.code === 'info-mismatch') this.infoMismatch()
      else this.log('pipe: /v1/info could not be fetched (' + e.code + ')')
      throw e
    }
    if (!this.live()) return info
    if (st.info && JSON.stringify(st.info.caa) !== JSON.stringify(info.caa)) this.log('pipe: the service’s list of CAA records changed')
    const offered = this.appsOffered()
    this.setService((x) => { x.info = info; x.infoAt = this.t.now(); delete x.infoMismatch })
    if (this.appsOffered() !== offered) { this.log(offered ? 'pipe: the service no longer offers a second domain for shared pages' : 'pipe: the service offers a second domain for shared pages'); this.renewal.plan(); this.appsRecheck(); this.changed() }
    return info
  }

  infoMismatch() {
    this.log('pipe: the issuer named another domain or relay than the one built in; kept what this PC has (info-mismatch)')
    const first = !(readState(this.dir).service || {}).infoMismatch
    this.setService((x) => { x.infoMismatch = this.t.now() })
    if (first) this.notify({ title: 'Awaydesk', body: 'Warning: the Awaydesk (beta) service named another domain or relay than the one built into this Hub. Check Settings, Remote access.', tag: 'pipe-info', url: '/' })
    this.changed()
  }

  async recheckCaa(r) {
    try {
      await this.refreshInfo(true)
      const c = await this.caaCheck()()
      r.caa = Object.assign({}, r.caa, { state: c.ok || c.clean ? 'ok' : c.wrong ? 'wrong' : 'failed', oneService: !c.ok && !!c.clean, show: String(c.show || '').slice(0, 2000), digest: c.digest || null, wrongSets: Array.isArray(c.wrongSets) ? c.wrongSets.slice(0, 50) : [] })
    } catch (e) {  }
    r.rechecked = true
    this.watched(r)
  }

  setEnabled(on) {
    const c = readConfig(this.dir)
    if (!c) return false
    c.enabled = !!on
    writeConfig(this.dir, c)
    this.reload()
    return true
  }

  labelRefused() {
    if (this.labelSentAt == null || this.t.now() - this.labelSentAt > LABEL_RECENT_MS || this.t.now() < this.labelSentAt) {
      this.log('pipe: the relay said the address was changed too often, but none was sent in the last 30 seconds; ignored')
      return
    }
    this.labelSentAt = null
    if (this.labelTimer) { this.t.clearTimeout(this.labelTimer); this.labelTimer = null }
    const st = readState(this.dir)
    const c = readConfig(this.dir)
    const confirmed = typeof st.labelConfirmed === 'string' ? st.labelConfirmed : null
    const before = this.labelBefore
    const unsure = !!before && before !== confirmed
    this.labelBefore = null
    const kept = !before || !c || !LABEL_RE.test(before)
    this.log('pipe: the relay refused the new address (changed too often); ' + (kept ? 'this PC keeps it, and devices may not reach it until it is reset again' : 'the address stays as it was'))
    if (!kept && c.label !== before) {
      c.label = before
      writeConfig(this.dir, c)
      st.labelBack = { at: this.t.now(), unsure, label: before }
      writeState(this.dir, st)
      this.quietLabel = true
      try { this.reload() } finally { this.quietLabel = false }
    }
    this.emit('notice', kept ? 'The Remote access address was changed too often, so the new address may not work. Reset it again in a minute.' : 'The Remote access address was changed too often, so it stays as it was. Try again in a minute.')
  }

  sendLabel(before) {
    if (!this.client || !this.client.setLabel(labelHash(this.config.label))) return
    this.labelBefore = before
    this.labelSentAt = this.t.now()
    this.armLabelConfirm()
  }

  armLabelConfirm() {
    if (this.labelTimer) this.t.clearTimeout(this.labelTimer)
    const client = this.client
    this.labelTimer = this.t.setTimeout(() => {
      this.labelTimer = null
      if (!client || this.client !== client || !client.session || !this.config || !LABEL_RE.test(String(this.config.label || ''))) return
      this.confirmLabel()
    }, this.s.labelConfirmMs || LABEL_CONFIRM_MS)
    if (this.labelTimer && this.labelTimer.unref) this.labelTimer.unref()
  }

  confirmLabel() {
    this.labelBefore = null
    this.labelSentAt = null
    const st = readState(this.dir)
    const label = this.config.label
    const back = st.labelBack && typeof st.labelBack === 'object' ? st.labelBack : null
    const newBack = !back ? null : back.label !== label ? null : back.unsure ? Object.assign({}, back, { unsure: false }) : back
    if (st.labelConfirmed === label && newBack === back && st.labelsSent === undefined) return
    st.labelConfirmed = label
    st.labelBack = newBack
    delete st.labelsSent
    writeState(this.dir, st)
  }

  resetAddress() {
    const c = readConfig(this.dir)
    if (!c) return false
    c.label = require('./identity').newLabel()
    writeConfig(this.dir, c)
    this.reload()
    return true
  }

  close() {
    this.closed = true
    if (this.regTimer) { this.t.clearTimeout(this.regTimer); this.regTimer = null }
    if (this.limitTimer) { this.t.clearTimeout(this.limitTimer); this.limitTimer = null }
    this.off()
    for (const t of this.phones) t.destroy()
    this.removeAllListeners()
  }
}

module.exports = { PipeService, files, readConfig, writeConfig, readState, writeState, readText, writeText, hostsOf, dnsFor, obtainCertificate, phoneHandler, clearCaaWarning, knownOf }
