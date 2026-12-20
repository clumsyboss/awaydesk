const fs = require('fs')
const path = require('path')
const { ensureIdentity, newLabel } = require('./identity')
const { PipeClient } = require('./client')
const { labelHash } = require('./identity')
const issuer = require('./issuer')
const S = require('./service')
const svc = require('./svc')
const { caaReadBack, publicDoh } = require('./caa')
const { SetupError, signInOnce } = require('./setup')

const MODE_FILES = ['identity.json', 'tls-key.pem', 'tls-cert.pem', 'config.json', 'state.json', 'pass.json', 'dns-token', 'acme-account.pem']
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HANDOVER_MS = 10 * 60 * 1000
const WAIT_LINE = 'Getting this PC’s certificate. This process may take a few minutes.'
const EARLY_ASK_MS = 10 * 1000
const EARLY_WINDOW_MS = 3 * 60 * 1000

function modeOf(dir) {
  const c = S.readConfig(dir)
  if (c) return c.mode === 'service' ? 'service' : 'own'
  const F = S.files(dir)
  return fs.existsSync(F.token) || fs.existsSync(F.account) ? 'own' : null
}

const targetOf = (config) => svc.serviceTarget({ issuer: config.issuer, domain: config.domain })

const cut = (ctx, step) => { if (ctx.services && ctx.services.cut) ctx.services.cut(step) }
const say = (ctx, step, ok, code, text) => (ctx.say ? ctx.say(step, ok, code, text) : text && ctx.io.out(text))

function setService(dir, fn) {
  const st = S.readState(dir)
  st.service = Object.assign({}, st.service)
  fn(st.service)
  S.writeState(dir, st)
}

function stopAt(ctx, code, text, extra) {
  setService(ctx.dir, (s) => { s.lastError = { code, at: Date.now() }; s.retryAt = null; if (!(extra && extra.notStopped)) s.stopped = code })
  return new SetupError(text, code)
}

function heldNames(dir, name) {
  try {
    const names = issuer.certInfo(S.readText(S.files(dir).cert)).names
    const mine = '*.' + name.split('.')[1] + '.'
    if (names.length === 1 && names[0] === name) return names
    return names.length === 2 && names.includes(name) && names.every((n) => n.startsWith(mine)) ? names : null
  } catch { return null }
}

function heldProof(dir, name, key) {
  const cert = S.readText(S.files(dir).cert)
  const names = cert ? heldNames(dir, name) : null
  if (!names) return null
  try {
    const info = svc.checkLeaf(cert, key, names)
    return Date.now() >= info.notBefore && Date.now() < info.notAfter ? cert : null
  } catch { return null }
}

async function setupService(ctx, flags, sw) {
  const { dir } = ctx
  const s = ctx.services || {}
  const sleep = s.sleep || realSleep
  const target = svc.serviceTarget(flags)
  const { identity, made } = ensureIdentity(dir)
  say(ctx, 'identity', true, null, (made ? 'Made' : 'Kept') + ' this PC’s identity: ' + identity.pcid)
  cut(ctx, 'identity')
  const F = S.files(dir)
  if (!S.readText(F.key)) S.writeText(F.key, await issuer.newKey())
  const key = S.readText(F.key)
  say(ctx, 'key', true, null, 'This PC’s TLS key is ready.')
  cut(ctx, 'key')
  const client = new svc.IssuerClient({ target, identity, dir, fetch: s.issuerFetch, random: s.random, client: 'remote-cc-hub-setup' })

  const old = S.readConfig(dir)
  const keep = old && old.mode === 'service' && old.domain === target.domain
  const label = keep && old.label ? old.label : newLabel()
  const config = { mode: 'service', enabled: keep ? !!old.enabled : false, issuer: target.issuer, domain: target.domain, relay: target.relay, relayHost: target.relayHost,
    label, host: label + '.' + identity.pcid + '.' + target.domain, registeredAt: keep ? old.registeredAt || null : null }

  let waited = 0
  const handsOver = (ms) => !sw && waited + ms > HANDOVER_MS
  const handOver = async (code, retryAt) => {
    config.enabled = true
    S.writeConfig(dir, config)
    setService(dir, (x) => { x.retryAt = retryAt; x.lastError = code ? { code, at: Date.now(), during: 'registration' } : null; delete x.stopped; if (flags.invite && !config.registeredAt) x.pendingInvite = flags.invite })
    const hub = await ctx.hub('reload')
    const told = code ? svc.sentence(code, { at: 'registration', retryAt }) : svc.QUEUED
    say(ctx, 'handover', true, code || 'queued', told + ' ' + (hub ? 'The Hub finishes the setup by itself and tells you when Remote access is on.' : 'Start the Hub (npm start or npm run start:bg) so it can finish the setup by itself.'))
    ctx.doneCode = 'handed-over'
  }

  let info = null
  for (let a = 0; !info; a++) {
    try { info = await client.info() } catch (e) {
      if (e.code === 'info-mismatch') {
        setService(dir, (x) => { x.lastError = { code: 'info-mismatch', at: Date.now() }; x.infoMismatch = Date.now() })
        throw new SetupError('Warning: the Awaydesk (beta) service named another domain or relay than the one built into this Hub, so nothing was changed. Do not use Remote access until this is explained.', 'info-mismatch')
      }
      if (s.maxWaits != null && a >= s.maxWaits) throw new SetupError(svc.sentence('unreachable', { at: 'registration' }), 'unreachable')
      const ms = client.waitMs({ own: true }, a)
      if (handsOver(ms)) return handOver('unreachable', Date.now() + ms)
      say(ctx, 'info', false, 'unreachable', svc.sentence('unreachable', { at: 'registration' }))
      waited += ms
      await sleep(ms)
    }
  }
  setService(dir, (x) => { x.info = info; x.infoAt = Date.now(); delete x.infoMismatch })
  say(ctx, 'info', true, null, 'Reached the Awaydesk (beta) service (' + target.domain + ').')
  cut(ctx, 'info')

  S.writeConfig(dir, config)

  const name = '*.' + identity.pcid + '.' + target.domain
  const apps = svc.appsDomainOf(info, target.domain)
  const held = heldNames(dir, name)
  const names = apps && held && held.includes('*.' + identity.pcid + '.' + apps) ? svc.certNames(identity.pcid, target.domain, apps) : [name]
  const csr = await svc.makeCsr(key, names)
  let op = config.registeredAt ? 'cert' : 'register'
  let invite = flags.invite || (S.readState(dir).service || {}).pendingInvite || null
  let attempt = 0
  let ready = null
  const now = s.now || (() => Date.now())
  let firstPollAt = null
  let waitShown = false
  while (!ready) {
    const fields = { csr }
    if (op === 'register') {
      const proof = invite ? null : heldProof(dir, name, key)
      if (!invite && !proof && info.registration === 'invite') {
        if (!flags.json) invite = String((await ctx.io.ask('Your invite code: ')) || '').trim() || null
        if (!invite) throw stopAt(ctx, 'invite-needed', svc.sentence('invite-needed'), { notStopped: true })
      }
      if (invite) { fields.invite = invite; setService(dir, (x) => { x.pendingInvite = invite }) } else if (proof) fields.proofCert = proof
    }
    if (op === 'register') say(ctx, op, true, null, 'Registering this PC with the Awaydesk (beta) service…')
    else if (!waitShown) say(ctx, op, true, null, 'Asking the Awaydesk (beta) service for the certificate…')
    const r = await client.send(op, fields)
    cut(ctx, 'answer:' + op)
    setService(dir, (x) => { x.lastAsk = Date.now() })
    if (r.kind === 'ready') { ready = r.body; break }
    if (r.kind === 'poll') {
      if (op === 'register') { config.registeredAt = Date.now(); S.writeConfig(dir, config); op = 'cert' }
      if (firstPollAt === null) firstPollAt = now()
      const early = r.retry <= 60 && now() - firstPollAt < EARLY_WINDOW_MS
      const ms = early ? EARLY_ASK_MS : svc.pollMs(r.retry)
      if (handsOver(ms)) return handOver(null, Date.now() + ms)
      waited += ms
      if (!waitShown) { waitShown = true; say(ctx, 'wait', true, r.state, WAIT_LINE) }
      await sleep(ms)
      continue
    }
    if (r.kind === 'unknown-pc') {
      config.registeredAt = null
      S.writeConfig(dir, config)
      op = 'register'
      waited += svc.MIN
      await sleep(svc.MIN)
      continue
    }
    if (r.kind === 'wait') {
      const ms = client.waitMs(r, attempt++)
      const retryAt = Date.now() + ms
      setService(dir, (x) => { x.lastError = { code: r.code, at: Date.now() }; x.retryAt = retryAt })
      if (s.maxWaits != null && attempt > s.maxWaits) throw new SetupError(svc.sentence(r.code, { at: 'registration', retryAt }), r.code)
      if (handsOver(ms)) return handOver(r.code, retryAt)
      say(ctx, 'wait', false, r.code, svc.sentence(r.code, { at: 'registration', retryAt }))
      waited += ms
      await sleep(ms)
      continue
    }
    if (r.code === 'invite-bad') setService(dir, (x) => { delete x.pendingInvite })
    if (r.code === 'bad-proof' || r.bug) (ctx.log || (() => {}))('pipe: the issuer answered ' + r.code)
    throw stopAt(ctx, r.code, svc.sentence(r.code, { minutes: r.minutes }) || 'The Awaydesk (beta) service refused this PC (' + r.code + ').')
  }

  let got
  try { got = svc.saveReady(dir, ready, key, names, Date.now()) } catch (e) {
    throw stopAt(ctx, e.code || 'cert-bad', e.message + ' Nothing was changed; run npm run pipe:setup again later.', { notStopped: true })
  }
  if (!config.registeredAt) config.registeredAt = Date.now()
  S.writeConfig(dir, config)
  cut(ctx, 'cert-written')
  if (sw) sw.done()
  if (ctx.afterCert) ctx.afterCert()
  say(ctx, 'cert', true, null, 'Got the certificate for ' + name + ', valid until ' + new Date(got.notAfter).toISOString().slice(0, 10) + '.')

  const pub = s.publicDns || publicDoh()
  const want = svc.caaWantFromInfo(target.domain, identity.pcid, info)
  const wait = s.caaWait || { everyMs: 15000, timeoutMs: 10 * 60 * 1000 }
  const end = Date.now() + wait.timeoutMs
  let oneService = false
  for (;;) {
    const r = await caaReadBack(pub, want)
    if (r.ok || r.clean) { oneService = !r.ok; break }
    if (Date.now() >= end) {
      if (config.enabled) { config.enabled = false; S.writeConfig(dir, config); await ctx.hub('reload') }
      throw new SetupError('The CAA records on public DNS are not the ones the Awaydesk (beta) service names, so setup stops here and Remote access is off (an extra record could let someone else get a certificate). Seen: ' + r.show + '.', 'caa')
    }
    await sleep(wait.everyMs)
  }
  S.writeState(dir, S.clearCaaWarning(S.readState(dir), oneService))
  say(ctx, 'caa', true, null, 'The CAA records on public DNS are the ones the service names.')

  let signed = await signInOnce(identity, config, null, s, svc.readPass(dir))
  if (signed.how === 'denied' && signed.detail && signed.detail.code === 'pass') {
    const p = await client.send('pass', {})
    if (p.kind === 'ready') { svc.savePass(dir, p.body); signed = await signInOnce(identity, config, null, s, svc.readPass(dir)) }
  }
  if (signed.how !== 'online') {
    const code = signed.detail && signed.detail.code
    if (code === 'blocked') throw stopAt(ctx, 'blocked', svc.sentence('blocked'))
    throw new SetupError(code ? 'The relay refused this PC (' + code + ').' : 'Could not reach the relay at ' + config.relay + '.', code ? 'relay-' + code : 'relay-unreachable')
  }
  say(ctx, 'relay', true, null, 'Signed in to the relay.')
  cut(ctx, 'signed-in')
  config.enabled = true
  S.writeConfig(dir, config)
  const hub = await ctx.hub('reload')
  say(ctx, 'on', true, null, 'Remote access is on.' + (hub ? '' : ' Start the Hub (npm start or npm run start:bg) to use it.'))
  await offerPrevious(ctx)
}

async function offerPrevious(ctx) {
  for (const m of ['own', 'service']) {
    const prev = path.join(ctx.dir, 'previous-' + m)
    if (!fs.existsSync(prev) || fs.existsSync(path.join(prev, 'unfinished'))) continue
    if (ctx.say && ctx.io.ask && !ctx.json) {
      const a = String((await ctx.io.ask('Delete the files kept from ' + m + ' mode (' + prev + ')? [y/N] ')) || '').trim().toLowerCase()
      if (a === 'y' || a === 'yes') { fs.rmSync(prev, { recursive: true, force: true }); say(ctx, 'previous', true, 'deleted', 'Deleted the files kept from ' + m + ' mode.'); continue }
    }
    say(ctx, 'previous', true, 'kept', 'Kept the files of ' + m + ' mode in ' + prev + '.')
  }
}

async function undoUnfinished(ctx) {
  for (const m of ['own', 'service']) {
    const prev = path.join(ctx.dir, 'previous-' + m)
    const u = path.join(prev, 'unfinished')
    if (!fs.existsSync(u)) continue
    let j = null
    try { j = JSON.parse(fs.readFileSync(u, 'utf8')) } catch { j = null }
    const named = new Set(j && Array.isArray(j.files) ? j.files.filter((f) => MODE_FILES.includes(f)) : MODE_FILES.filter((f) => fs.existsSync(path.join(prev, f))))
    for (const f of named) if (fs.existsSync(path.join(prev, f))) fs.renameSync(path.join(prev, f), path.join(ctx.dir, f))
    for (const f of MODE_FILES) if (!named.has(f)) fs.rmSync(path.join(ctx.dir, f), { force: true })
    fs.rmSync(prev, { recursive: true, force: true })
    if (j && j.enabled === true) {
      const c = S.readConfig(ctx.dir)
      if (c) { c.enabled = true; S.writeConfig(ctx.dir, c) }
    }
    await ctx.hub('reload')
    say(ctx, 'undo', true, 'undone', 'A switch of mode that did not finish was undone: Remote access is back as it was in ' + m + ' mode.')
  }
}

async function runSwitch(ctx, flags, from, to) {
  const prev = path.join(ctx.dir, 'previous-' + from)
  if (fs.existsSync(prev) && fs.readdirSync(prev).length) throw new SetupError('The folder ' + prev + ' from an earlier switch is in the way, so nothing was changed. Move or delete it, then run this again.', 'previous-exists')
  const c = S.readConfig(ctx.dir)
  const enabled = !!(c && c.enabled)
  if (c && c.enabled) { c.enabled = false; S.writeConfig(ctx.dir, c); await ctx.hub('reload') }
  say(ctx, 'switch', true, null, 'Switching this PC from ' + from + ' mode to ' + to + ' mode: Remote access is off, the ' + from + ' mode files go to ' + prev + '.')
  cut(ctx, 'off')
  const names = MODE_FILES.filter((f) => fs.existsSync(path.join(ctx.dir, f)))
  fs.mkdirSync(prev, { recursive: true })
  cut(ctx, 'folder')
  S.writeText(path.join(prev, 'unfinished'), JSON.stringify({ files: names, enabled }))
  cut(ctx, 'unfinished')
  try {
    for (const f of names) { fs.renameSync(path.join(ctx.dir, f), path.join(prev, f)); cut(ctx, 'moved:' + f) }
    const sw = { done: () => fs.rmSync(path.join(prev, 'unfinished'), { force: true }) }
    if (to === 'service') await setupService(ctx, Object.assign({}, flags), sw)
    else await require('./setup').setup(Object.assign({}, ctx, { afterCert: sw.done }), flags)
  } catch (e) {
    if (e && e.cutOff) throw e
    if (fs.existsSync(path.join(prev, 'unfinished'))) await undoUnfinished(ctx)
    throw e
  }
}

async function forgetService(ctx, flags, config, id) {
  const { dir, io } = ctx
  const s = ctx.services || {}
  config.enabled = false
  S.writeConfig(dir, config)
  await ctx.hub('reload')
  io.out('Remote access is off.')
  const client = new svc.IssuerClient({ target: targetOf(config), identity: id, dir, fetch: s.issuerFetch, random: s.random, client: 'remote-cc-hub-setup' })
  const r = await client.send('forget', {})
  if (r.kind !== 'done') throw new SetupError('The Awaydesk (beta) service could not be asked to forget this PC (' + (r.code || r.kind) + '). Nothing else was changed; run npm run pipe:forget again later.', r.code || 'forget')
  io.out('The Awaydesk (beta) service forgot this PC.')
  const c = new PipeClient({ relay: config.relay, identity: id, labelHash: labelHash(config.label), pass: svc.readPass(dir), clientName: 'remote-cc-hub-setup', noData: true, onPhone: (x) => x.destroy(), ca: s.ca, lookup: s.lookup, WebSocket: s.WebSocket })
  const asked = await c.forget(s.signInWaitMs || 20000)
  c.stop()
  io.out(asked ? 'The relay forgot this PC.' : !svc.readPass(dir) ? 'This PC never signed in to the relay, so the relay has nothing to forget.' : 'Could not reach the relay to make it forget this PC; it drops it by itself once the pass runs out.')
  if (flags.all) {
    fs.rmSync(dir, { recursive: true, force: true })
    io.out('Deleted this PC’s keys, certificate and settings for Remote access.')
  } else {
    for (const f of ['config.json', 'state.json', 'pass.json', 'tls-cert.pem']) fs.rmSync(path.join(dir, f), { force: true })
    io.out('Removed the certificate, pass and settings; kept this PC’s keys (npm run pipe:forget -- --all deletes them).')
  }
}

function statusService(ctx, config, st, certInfo, live) {
  const out = ctx.io.out
  const sv = st.service || {}
  const when = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })
  const unfinished = ['own', 'service'].some((m) => fs.existsSync(path.join(ctx.dir, 'previous-' + m, 'unfinished')))
  const ls = live && live.service
  const waiting = ls ? !!ls.waiting : !certInfo && Number.isFinite(sv.retryAt) && !sv.stopped && !unfinished
  const nextAt = ls ? ls.nextAskAt : sv.retryAt
  out('Mode: service')
  out('Service domain: ' + config.domain)
  out('Registration: ' + (waiting ? 'waiting; the Hub asks again ' + (Number.isFinite(nextAt) ? 'on ' + when(nextAt) : 'soon') + (live ? '' : ' (once the Hub is running)') : certInfo ? 'done' : 'not waiting; run npm run pipe:setup'))
  out('Certificate ends: ' + (certInfo ? when(certInfo.notAfter) : 'no certificate yet'))
  const pass = svc.readPass(ctx.dir)
  out('Pass ends: ' + (pass ? when(pass.passExp) : 'no pass yet'))
  const e = sv.lastError
  const text = e && e.code ? (ls && ls.lastError && ls.lastError.code === e.code && ls.lastError.text) || svc.sentence(e.code, { at: e.during === 'renewal' ? 'renewal' : 'registration', retryAt: sv.retryAt, notAfter: certInfo ? certInfo.notAfter : null,
    minutes: Number.isFinite(sv.clockOffset) ? Math.round(Math.abs(sv.clockOffset) / 60000) : null }) : null
  out('Last error: ' + (e && e.code ? e.code + (text ? ': ' + text : '') : 'none'))
  if (live && live.notice) out('Notice: ' + live.notice)
  if (!unfinished && fs.existsSync(path.join(ctx.dir, 'previous-own'))) out('Kept from own mode: ' + path.join(ctx.dir, 'previous-own') + ' (it holds the DNS token). Run npm run pipe:setup on the console to be asked whether to delete it.')
}

Object.assign(module.exports, { statusService, HANDOVER_MS, WAIT_LINE, EARLY_ASK_MS, EARLY_WINDOW_MS, heldProof, modeOf, setupService, runSwitch, undoUnfinished, offerPrevious, forgetService, targetOf, MODE_FILES, SvcError: svc.SvcError })
