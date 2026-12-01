const fs = require('fs')
const path = require('path')
const { ensureIdentity, loadIdentity, newLabel, labelHash } = require('./identity')
const { PipeClient, parseRelay } = require('./client')
const issuer = require('./issuer')
const S = require('./service')
const { caaWanted, caaNone, caaExact, caaReadBack, publicDoh, parseCaa } = require('./caa')

const HOST_RE = /^(?=.{4,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/

function hubCaller() {
  return async (action) => {
    const { loadHookSecret, PORT, DATA } = require('../server')
    const secret = loadHookSecret(DATA)
    const res = await require('../hello').provenRequest(PORT, secret, 'POST', (s) => '/claude-hub/pipe/' + s, { body: JSON.stringify({ action }) })
    try { return res.code === 200 ? JSON.parse(res.body) : null } catch { return null }
  }
}

function askHiddenTty(question, std) {
  const io = std || {}
  const stdin = io.input || process.stdin
  const stdout = io.output || process.stdout
  const exit = io.exit || process.exit
  return new Promise((resolve) => {
    stdout.write(question)
    let text = ''
    const raw = stdin.isTTY
    if (raw) stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n' || ch === '\u0004') { done(); return }
        if (ch === '\u0003') { done(); exit(130) }
        if (ch === '\u0008' || ch === '\u007f') text = text.slice(0, -1)
        else text += ch
      }
    }
    const done = () => { stdin.removeListener('data', onData); if (raw) stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); resolve(text) }
    stdin.on('data', onData)
  })
}
function consoleIo(std) {
  const readline = require('readline')
  const input = (std && std.input) || process.stdin
  const output = (std && std.output) || process.stdout
  return {
    out: std && std.output ? (s) => output.write(s + '\n') : (s) => console.log(s),
    ask: (q) => new Promise((resolve) => { const rl = readline.createInterface({ input, output }); rl.question(q, (a) => { rl.close(); resolve(a) }) }),
    askHidden: (q) => askHiddenTty(q, std),
  }
}

class SetupError extends Error {
  constructor(message, code) { super(message); if (code) this.code = code }
}

function signInOnce(identity, config, enrol, s, pass) {
  return new Promise((resolve) => {
    const c = new PipeClient({ relay: config.relay, identity, labelHash: labelHash(config.label), enrol, pass, clientName: 'remote-cc-hub-setup', noData: true, onPhone: (x) => x.destroy(), ca: s.ca, lookup: s.lookup, WebSocket: s.WebSocket, signInMs: 10000 })
    const timer = setTimeout(() => finish('timeout'), s.signInWaitMs || 20000)
    const finish = (how, detail) => { clearTimeout(timer); c.removeAllListeners('state'); c.stop({ bye: true }); resolve({ how, detail }) }
    c.on('state', (st, d) => { if (st === 'online') finish('online'); else if (st === 'denied') finish('denied', d) })
    c.start()
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function setup(ctx, flags) {
  const { dir, io } = ctx
  const s = ctx.services
  const old = S.readConfig(dir) || {}
  const domain = String((await io.ask('Your tunnel domain' + (old.domain ? ' [' + old.domain + ']' : ' (for example example.com)') + ': ')) || old.domain || '').trim().toLowerCase()
  if (!HOST_RE.test(domain)) throw new SetupError('That isn’t a domain name.')
  const defRelay = old.domain === domain && old.relay ? old.relay : 'wss://relay.' + domain
  const relayIn = String((await io.ask('The relay’s address [' + defRelay + ']: ')) || defRelay).trim()
  let relay
  try { relay = parseRelay(relayIn) } catch (e) { throw new SetupError(e.message) }
  if (relay.host !== 'relay.' + domain) throw new SetupError('The relay’s address must be relay.' + domain + ' (with a port if it isn’t on 443).')
  const enrol = String(await io.ask('The one-time enrolment code from the relay (empty if this PC is already enrolled): ')).trim()
  const F = S.files(dir)
  const hadToken = !!(S.readText(F.token) || '').trim()
  const token = String(await io.askHidden('The DNS token (typed hidden' + (hadToken ? '; empty keeps the saved one' : '') + '): ')).trim()
  if (token) { if (/\s/.test(token) || token.length > 200) throw new SetupError('That doesn’t look like a DNS token.'); S.writeText(F.token, token) } else if (!hadToken) throw new SetupError('A DNS token is needed.')
  io.out('Saved the DNS token (only in its own file).')

  const { identity, made } = ensureIdentity(dir)
  io.out((made ? 'Made' : 'Kept') + ' this PC’s identity: ' + identity.pcid)
  if (!S.readText(F.key)) S.writeText(F.key, await issuer.newKey())
  if (!S.readText(F.account)) S.writeText(F.account, await issuer.newKey())
  const directory = s.directoryUrl || (flags.staging ? issuer.LE_STAGING : issuer.LE_PRODUCTION)
  const config = Object.assign({}, old, {
    enabled: !!old.enabled && old.domain === domain, domain, relay: relay.url, relayHost: relay.host,
    label: old.label && old.domain === domain ? old.label : newLabel(),
    acme: { directory, accountUrl: old.acme && old.acme.directory === directory ? old.acme.accountUrl : null },
    dns: { provider: 'cloudflare', zoneId: old.dns && old.domain === domain ? old.dns.zoneId : null },
  })
  config.host = config.label + '.' + identity.pcid + '.' + domain + (relay.port === 443 ? '' : ':' + relay.port)
  S.writeConfig(dir, config)

  io.out('Certificate authority: ' + (flags.staging ? 'Let’s Encrypt staging (for testing)' : s.directoryUrl ? directory : 'Let’s Encrypt'))
  config.acme.accountUrl = await issuer.ensureAccount({ directoryUrl: directory, accountKey: S.readText(F.account), accountUrl: config.acme.accountUrl || undefined, makeClient: s.makeClient })
  S.writeConfig(dir, config)

  const dns = s.dns ? s.dns(config) : S.dnsFor(dir, config)
  if (dns.zoneId) { config.dns.zoneId = await dns.zoneId(); S.writeConfig(dir, config) }
  const pub = s.publicDns || publicDoh()
  let addrs = await pub.addresses(relay.host).catch(() => ({ A: [], AAAA: [] }))
  if (!addrs.A.length && !addrs.AAAA.length) {
    const typed = String(await io.ask('relay.' + domain + ' has no address yet. The server’s IP address(es), comma separated: ')).split(',').map((x) => x.trim()).filter(Boolean)
    addrs = { A: typed.filter((x) => require('net').isIPv4(x)), AAAA: typed.filter((x) => require('net').isIPv6(x)) }
    if (!addrs.A.length && !addrs.AAAA.length) throw new SetupError('No IP address for the relay.')
    for (const t of ['A', 'AAAA']) await dns.replace(relay.host, t, addrs[t])
    io.out('Wrote the relay’s address records.')
  }
  config.relayAddresses = addrs.A.concat(addrs.AAAA)
  const wild = '*.' + identity.pcid + '.' + domain
  for (const t of ['A', 'AAAA']) await dns.replace(wild, t, addrs[t])
  io.out('Wrote ' + wild + ' (DNS only, no proxy).')
  const stopWrong = async (text) => {
    if (config.enabled) { config.enabled = false; S.writeConfig(dir, config); await ctx.hub('reload') }
    throw new SetupError(text)
  }
  const want = caaWanted(domain, config.acme.accountUrl)
  for (const name of Object.keys(want)) {
    try { await dns.replace(name, 'CAA', want[name]) } catch (e) {
      await stopWrong('The CAA records at ' + name + ' could not be written (' + String((e && e.message) || e).slice(0, 200) + '), so setup stops here and Remote access is off. Run npm run pipe:setup again.')
    }
  }
  const none = caaNone(domain, identity.pcid)
  for (const name of Object.keys(none)) {
    let n = 0
    try {
      n = (await dns.list(name, 'CAA')).length
      if (n) await dns.remove(name, 'CAA')
    } catch (e) {
      await stopWrong('A CAA record at ' + name + ' could not be checked or removed (' + String((e && e.message) || e).slice(0, 200) + '), so setup stops here and Remote access is off. Remove any CAA record at ' + name + ' in your DNS account and run npm run pipe:setup again.')
    }
    if (n) io.out('Removed ' + n + ' CAA record' + (n === 1 ? '' : 's') + ' at ' + name + ': that name belongs to this PC alone, and a CAA record there would set aside the ones above.')
  }
  io.out('Wrote the CAA records. Reading them back over public DNS…')
  const wait = s.caaWait || { everyMs: 15000, timeoutMs: 10 * 60 * 1000 }
  const end = Date.now() + wait.timeoutMs
  let oneService = false
  for (;;) {
    const r = await caaReadBack(pub, Object.assign({}, want, none))
    if (r.ok || r.clean) { oneService = !r.ok; break }
    if (Date.now() >= end) {
      await stopWrong('The CAA records on public DNS are not exactly the ones this PC needs, so setup stops here and Remote access is off (an extra record could let someone else get a certificate). Seen: ' + r.show + '. If Cloudflare added records of its own, turn off Universal SSL for this zone and run npm run pipe:setup again.')
    }
    await sleep(wait.everyMs)
  }
  io.out(oneService ? 'CAA is exactly right on the public resolver that could be reached (the other one could not be reached from this network).' : 'CAA is exactly right on both public resolvers.')
  S.writeState(dir, S.clearCaaWarning(S.readState(dir), oneService))
  S.writeConfig(dir, config)

  const signed = await signInOnce(identity, config, enrol || null, s)
  if (signed.how !== 'online') {
    const code = signed.detail && signed.detail.code
    throw new SetupError(code === 'unknown-pc' ? 'The relay doesn’t know this PC: it needs a fresh enrolment code (hubpipe enrol on the server).' : code ? 'The relay refused this PC (' + code + ').' : 'Could not reach the relay at ' + config.relay + '.')
  }
  io.out('Signed in to the relay.')

  const have = S.readText(F.cert)
  let info = null
  try { info = have ? issuer.certInfo(have) : null } catch { info = null }
  if (info && info.names.length === 1 && info.names[0] === wild && Date.now() < info.renewAt && S.readState(dir).certs.some((c) => c.serial === info.serial)) {
    io.out('Kept the certificate (valid until ' + new Date(info.notAfter).toISOString().slice(0, 10) + ').')
  } else {
    io.out('Getting the certificate for ' + wild + ' (this can take a few minutes)…')
    const r = await S.obtainCertificate(dir, config, identity.pcid, s, (x) => io.out('  ' + x.replace(/^issuer: /, '')))
    if (ctx.afterCert) ctx.afterCert()
    io.out('Got the certificate, valid until ' + new Date(r.notAfter).toISOString().slice(0, 10) + '.' + (r.cleanupFailed ? ' (The DNS record for the check could not be removed; remove _acme-challenge records by hand.)' : ''))
  }
  config.enabled = true
  S.writeConfig(dir, config)
  const hub = await ctx.hub('reload')
  io.out('Remote access is on.' + (hub ? '' : ' Start the Hub (npm start or npm run start:bg) to use it.'))
  io.out('Next: npm run pipe:link for a pairing link (or Add a device in the Hub).')
  await M.offerPrevious(ctx)
}

async function status(ctx) {
  const { dir, io } = ctx
  const config = S.readConfig(dir)
  if (!config) { io.out('Remote access isn’t set up. Run npm run pipe:setup.'); return }
  const id = loadIdentity(dir)
  const st = S.readState(dir)
  const live = await ctx.hub('status')
  io.out('Remote access: ' + (config.enabled ? 'on' : 'off'))
  io.out('Connected to the relay: ' + (live ? (live.state === 'on' ? 'yes' : 'no (' + live.state + (live.problem ? ': ' + live.problem : '') + ')') : 'the Hub isn’t running'))
  if (id) io.out('Address: ••••••.' + id.pcid + '.' + config.domain + (config.host && /:\d+$/.test(config.host) ? config.host.match(/:\d+$/)[0] : ''))
  let info = null
  try { info = issuer.certInfo(S.readText(S.files(dir).cert)) } catch { info = null }
  io.out('Certificate: ' + (info ? 'valid until ' + new Date(info.notAfter).toISOString().slice(0, 10) + ', renewal from ' + new Date(info.renewAt).toISOString().slice(0, 10) : 'none'))
  if (st.renewal && st.renewal.error && (!st.renewal.lastOk || st.renewal.failedAt > st.renewal.lastOk)) io.out('Last renewal failed: ' + st.renewal.error)
  const w = st.watch
  io.out('Certificate watch: ' + (!w ? 'not run yet' : !w.ok ? 'last lookup failed (' + new Date(w.at).toISOString().slice(0, 16).replace('T', ' ') + ')' : ((Number.isInteger(w.unknownCount) ? w.unknownCount : (w.unknown || []).length) ? 'WARNING: ' + (Number.isInteger(w.unknownCount) ? w.unknownCount : w.unknown.length) + ' certificate(s) this PC did not ask for' : 'nothing unknown') + (w.caa === 'wrong' ? '; WARNING: the CAA records are not exactly this PC’s' : '') + ' (' + new Date(w.at).toISOString().slice(0, 16).replace('T', ' ') + ')'))
  if (config.mode === 'service') M.statusService(ctx, config, st, info, live)
}

async function onOff(ctx, on) {
  const config = S.readConfig(ctx.dir)
  if (!config) throw new SetupError('Remote access isn’t set up. Run npm run pipe:setup.')
  config.enabled = on
  S.writeConfig(ctx.dir, config)
  const hub = await ctx.hub('reload')
  ctx.io.out('Remote access is ' + (on ? 'on' : 'off') + '.' + (hub ? '' : ' (The Hub isn’t running; this applies when it starts.)'))
}

async function link(ctx) {
  const r = await ctx.hub('ticket')
  if (!r) throw new SetupError('The Hub isn’t running. Start it first (npm start or npm run start:bg).')
  if (!r.ok) throw new SetupError(r.error || 'No pairing link.')
  ctx.io.out('Open this on the device within 10 minutes (it works once):')
  ctx.io.out('  ' + r.url)
  if (ctx.open) await ctx.open().catch(() => {})
}

async function reset(ctx) {
  const config = S.readConfig(ctx.dir)
  if (!config) throw new SetupError('Remote access isn’t set up.')
  config.label = newLabel()
  const id = loadIdentity(ctx.dir)
  if (id) config.host = config.label + '.' + id.pcid + '.' + config.domain + (/:\d+$/.test(config.host || '') ? config.host.match(/:\d+$/)[0] : '')
  S.writeConfig(ctx.dir, config)
  const hub = await ctx.hub('reload')
  if (hub) await ctx.hub('removeAllDevices')
  const dataDir = ctx.dataDir || path.dirname(ctx.dir)
  const gone = require('../devices').removeAllIn(dataDir, { codes: true })
  if (!gone.ok) throw new SetupError(gone.error)
  ctx.io.out('New address made. Every device was removed and needs to pair again (npm run pipe:link).' + (hub ? '' : ' The relay learns it when the Hub next starts.'))
}

async function forget(ctx, flags) {
  const { dir, io } = ctx
  const s = ctx.services
  const config = S.readConfig(dir)
  const id = loadIdentity(dir)
  if (!config || !id) throw new SetupError('Remote access isn’t set up.')
  if (config.mode === 'service') return M.forgetService(ctx, flags, config, id)
  config.enabled = false
  S.writeConfig(dir, config)
  await ctx.hub('reload')
  io.out('Remote access is off.')
  const c = new PipeClient({ relay: config.relay, identity: id, labelHash: labelHash(config.label), clientName: 'remote-cc-hub-setup', noData: true, onPhone: (x) => x.destroy(), ca: s.ca, lookup: s.lookup, WebSocket: s.WebSocket })
  const asked = await c.forget(s.signInWaitMs || 20000)
  c.stop()
  io.out(asked ? 'The relay forgot this PC.' : 'Could not reach the relay to make it forget this PC (its administrator can: hubpipe forget ' + id.pcid + ').')
  try {
    const dns = s.dns ? s.dns(config) : S.dnsFor(dir, config)
    const wild = '*.' + id.pcid + '.' + config.domain
    for (const t of ['A', 'AAAA']) await dns.remove(wild, t)
    const mine = config.acme && config.acme.accountUrl ? caaWanted(config.domain, config.acme.accountUrl)[config.domain] : []
    if (mine.length) await dns.removeValues(config.domain, 'CAA', mine)
    io.out('Removed ' + wild + ' and the CAA records for ' + config.domain + ' that name this PC’s account (any others are left as they are).')
  } catch (e) { io.out('Could not remove the DNS records: ' + e.message) }
  if (flags.all) {
    fs.rmSync(dir, { recursive: true, force: true })
    io.out('Deleted this PC’s keys, certificate, DNS token and settings for Remote access.')
  } else io.out('Kept this PC’s keys and settings (npm run pipe:forget -- --all deletes them).')
}

async function setupAny(ctx, flags) {
  await M.undoUnfinished(ctx)
  const cur = M.modeOf(ctx.dir)
  const want = flags.own ? 'own' : flags.service ? 'service' : cur || ctx.fresh || 'own'
  if (flags.json && want === 'own') throw new SetupError('--json is for service mode; own mode asks its questions on the console.', 'own-json')
  if (cur && cur !== want) return M.runSwitch(ctx, flags, cur, want)
  return want === 'service' ? M.setupService(ctx, flags) : setup(ctx, flags)
}

const COMMANDS = { setup: setupAny, status, on: (c) => onOff(c, true), off: (c) => onOff(c, false), link, reset, forget }

async function runCommand(name, argv, ctxIn) {
  const ctx = Object.assign({}, ctxIn)
  const val = (f) => { const i = argv.indexOf(f); return i >= 0 && i + 1 < argv.length ? String(argv[i + 1]) : null }
  const flags = { staging: argv.includes('--staging'), all: argv.includes('--all'), service: argv.includes('--service'), own: argv.includes('--own'),
    json: argv.includes('--json'), invite: val('--invite'), issuer: val('--issuer'), domain: val('--domain') }
  const fn = COMMANDS[name]
  if (!fn) { ctx.io.out('usage: node src/pipe/setup.js setup|status|on|off|link|reset|forget [--staging] [--all] [--service|--own] [--invite <code>] [--json]'); return 2 }
  const out = ctx.io.out
  ctx.json = flags.json
  ctx.say = flags.json ? (step, ok, code, text) => out(JSON.stringify({ step, ok, code: code || null, text: text || '' })) : (step, ok, code, text) => { if (text) out(text) }
  if (flags.json) ctx.io = Object.assign({}, ctx.io, { out: (text) => ctx.say('info', true, null, text) })
  try {
    if (flags.service && flags.own) throw new SetupError('Choose one: --service or --own.', 'flags')
    await fn(ctx, flags)
    if (flags.json) ctx.say('done', true, ctx.doneCode || null, '')
    return 0
  } catch (e) {
    if (e && e.cutOff) return 9
    const text = e instanceof SetupError || e instanceof issuer.IssueError || e instanceof M.SvcError || (e && e.code === 'dns') ? e.message : 'That did not work: ' + issuer.safeReason(e)
    if (flags.json) ctx.say('done', false, (e && typeof e.code === 'string' && e.code) || 'error', text)
    else out(text)
    return 1
  }
}

module.exports = { runCommand, caaWanted, caaExact, publicDoh, parseCaa, SetupError, consoleIo, askHiddenTty, signInOnce, setup }
const M = require('./setup-service')

if (require.main === module) {
  const DATA = process.env.CLAUDE_HUB_HOME || path.join(require('os').homedir(), '.claude-hub')
  const [name, ...rest] = process.argv.slice(2)
  runCommand(name, rest, {
    dir: path.join(DATA, 'pipe'), io: consoleIo(), services: {}, hub: hubCaller(), fresh: 'service',
    open: async () => { const { PORT } = require('../server'); await require('../opener').openUrl('http://127.0.0.1:' + PORT + '/') },
  }).then((code) => process.exit(code))
}
