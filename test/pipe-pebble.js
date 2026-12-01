const dns = require('dns')
const fs = require('fs')
const https = require('https')
const os = require('os')
const path = require('path')
const { spawn, execFileSync } = require('child_process')
const acme = require('acme-client')
const { check, finish, sleep } = require('./pipe-helpers')
const { issue, ensureAccount, newKey, certInfo } = require('../src/pipe/issuer')

const BIN = process.env.PIPE_PEBBLE_BIN || path.resolve(__dirname, '..', '..', 'pebble-bin')
const PEBBLE = path.join(BIN, 'pebble-windows-amd64', 'windows', 'amd64', 'pebble.exe')
const CHALL = path.join(BIN, 'pebble-challtestsrv-windows-amd64', 'windows', 'amd64', 'pebble-challtestsrv.exe')
const DIRECTORY = 'https://127.0.0.1:9450/dir'
const DNS_AT = '127.0.0.1:9452'
const NAME = '*.abcdefghij2345672345.example.test'
const TXT = '_acme-challenge.abcdefghij2345672345.example.test'

function findOpenssl() {
  for (const c of ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe']) if (fs.existsSync(c)) return c
  return 'openssl'
}

async function mgmt(pathname, body) {
  const res = await fetch('http://127.0.0.1:9453' + pathname, { method: 'POST', body: JSON.stringify(body) })
  if (res.status !== 200) throw new Error(pathname + ' answered ' + res.status)
}

async function main() {
  if (process.platform !== 'win32' || !fs.existsSync(PEBBLE) || !fs.existsSync(CHALL)) {
    console.log('Pebble is not here (' + BIN + '), so the order against it is skipped.')
    return
  }
  console.log('One order against the local Pebble test authority')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-pipe-pebble-'))
  const procs = []
  let log = null
  try {
    execFileSync(findOpenssl(), ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem'), '-days', '1', '-subj', '/CN=pebble-local',
      '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' })
    fs.writeFileSync(path.join(tmp, 'pebble.json'), JSON.stringify({ pebble: {
      listenAddress: '127.0.0.1:9450', managementListenAddress: '127.0.0.1:9451',
      certificate: path.join(tmp, 'cert.pem'), privateKey: path.join(tmp, 'key.pem'),
      httpPort: 9454, tlsPort: 9455, ocspResponderURL: '', externalAccountBindingRequired: false,
    } }))
    const env = Object.assign({}, process.env, { PEBBLE_VA_NOSLEEP: '1', PEBBLE_WFE_NONCEREJECT: '0' })
    log = fs.openSync(path.join(tmp, 'servers.log'), 'a')
    procs.push(spawn(CHALL, ['-dnsserver', DNS_AT, '-management', '127.0.0.1:9453', '-http01', '', '-https01', '',
      '-tlsalpn01', '', '-doh', '', '-defaultIPv4', '127.0.0.1', '-defaultIPv6', ''], { cwd: tmp, env, stdio: ['ignore', log, log] }))
    procs.push(spawn(PEBBLE, ['-config', path.join(tmp, 'pebble.json'), '-dnsserver', DNS_AT], { cwd: tmp, env, stdio: ['ignore', log, log] }))
    acme.axios.defaults.httpsAgent = new https.Agent({ ca: fs.readFileSync(path.join(tmp, 'cert.pem')) })
    for (let i = 0; ; i++) {
      try { await acme.axios.get(DIRECTORY); break } catch (e) { if (i > 50) throw e; await sleep(200) }
    }
    for (let i = 0; ; i++) {
      try { await mgmt('/clear-txt', { host: 'nothing.test.' }); break } catch (e) { if (i > 50) throw e; await sleep(200) }
    }

    const calls = []
    const adapter = {
      async createTxt(name, value) { calls.push('create ' + name); await mgmt('/set-txt', { host: name + '.', value }) },
      async removeTxt(name) { calls.push('remove ' + name); await mgmt('/clear-txt', { host: name + '.' }) },
    }
    const accountKey = await newKey()
    const certKey = await newKey()
    const accountUrl = await ensureAccount({ directoryUrl: DIRECTORY, accountKey })
    check('the account at the test authority: an address for CAA accounturi', /^https:\/\/127\.0\.0\.1:9450\//.test(accountUrl))
    const logs = []
    const t0 = Date.now()
    const r = await issue({ directoryUrl: DIRECTORY, accountKey, accountUrl, certKey, name: NAME, dns: adapter, log: (s) => logs.push(s),
      txtWait: { servers: [DNS_AT], everyMs: 200, timeoutMs: 20000 } })
    const ms = Date.now() - t0
    const chain = acme.crypto.splitPemChain(r.cert)
    const x = acme.crypto.readCertificateInfo(r.cert)
    check('a certificate for exactly ' + NAME + ' (' + ms + ' ms)', JSON.stringify(r.names) === JSON.stringify([NAME]) && JSON.stringify(x.domains.altNames) === JSON.stringify([NAME]))
    check('from Pebble, with its chain', /Pebble/.test(x.issuer.commonName || '') && chain.length >= 2)
    check('the same account, no clean-up failure', r.accountUrl === accountUrl && r.cleanupFailed === false)
    check('a serial, a SHA-256 fingerprint, and the renewal at two thirds', /^[0-9A-F]+$/.test(r.serial) && /^[0-9a-f]{64}$/.test(r.sha256) &&
      r.notAfter > Date.now() && Math.abs(r.renewAt - (r.notBefore + (r.notAfter - r.notBefore) * 2 / 3)) < 2)
    check('certInfo of the saved PEM says the same', certInfo(r.cert).serial === r.serial)
    check('the TXT record made once and removed once', JSON.stringify(calls) === JSON.stringify(['create ' + TXT, 'remove ' + TXT]))
    const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 })
    resolver.setServers([DNS_AT])
    const left = await resolver.resolveTxt(TXT).then((a) => a.length, () => 0)
    check('... and the test DNS no longer has it', left === 0)
    check('the log says it waited for DNS and names no key', logs.some((l) => /waiting for the DNS record/.test(l)) && !logs.some((l) => /PRIVATE KEY/.test(l)))

    const r2 = await issue({ directoryUrl: DIRECTORY, accountKey, accountUrl, certKey, name: NAME, dns: adapter, txtWait: { servers: [DNS_AT], everyMs: 200, timeoutMs: 20000 } })
    check('a second order on the same account: a new serial for the same name', r2.serial !== r.serial && JSON.stringify(r2.names) === JSON.stringify([NAME]))

    let wrong = null
    try { await issue({ directoryUrl: DIRECTORY, accountKey, accountUrl, certKey, name: '*.other2345672345.example.test', dns: { createTxt: async () => {}, removeTxt: async () => {} },
      txtWait: { servers: [DNS_AT], everyMs: 100, timeoutMs: 500 } }) } catch (e) { wrong = e }
    check('a TXT record that never shows: refused as txt-not-visible', !!wrong && wrong.code === 'txt-not-visible')
  } finally {
    await Promise.all(procs.map((p) => new Promise((res) => { if (p.exitCode !== null) return res(); p.once('exit', res); p.kill() })))
    if (log !== null) fs.closeSync(log)
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

main().then(finish, (e) => { console.error('FAIL', e && (e.stack || e)); check('the order against Pebble ran to the end', false, String(e && e.message)); finish() })
