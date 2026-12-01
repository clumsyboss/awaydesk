const fs = require('fs')
const https = require('https')
const net = require('net')
const os = require('os')
const path = require('path')
const { spawn, execFileSync } = require('child_process')
const acme = require('acme-client')
const { check, finish, sleep } = require('./pipe-helpers')
const { issue, ensureAccount, newKey } = require('../src/pipe/issuer')

const BIN = process.env.PIPE_PEBBLE_BIN || path.resolve(__dirname, '..', '..', 'pebble-bin')
const PEBBLE = path.join(BIN, 'pebble-windows-amd64', 'windows', 'amd64', 'pebble.exe')
const CHALL = path.join(BIN, 'pebble-challtestsrv-windows-amd64', 'windows', 'amd64', 'pebble-challtestsrv.exe')
const DIRECTORY = 'https://127.0.0.1:9631/dir'
const DNS_AT = '127.0.0.1:9633'
const NAME = '*.bcdefghijk2345672345.example.test'
const PORTS = [9631, 9632, 9633, 9634, 9635, 9636]

function findOpenssl() {
  for (const c of ['C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe', 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe']) if (fs.existsSync(c)) return c
  return 'openssl'
}
const portFree = (port) => new Promise((res) => { const s = net.createServer().once('error', () => res(false)).listen(port, '127.0.0.1', () => s.close(() => res(true))) })

async function mgmt(pathname, body) {
  const res = await fetch('http://127.0.0.1:9634' + pathname, { method: 'POST', body: JSON.stringify(body) })
  if (res.status !== 200) throw new Error(pathname + ' answered ' + res.status)
}

async function main() {
  if (process.platform !== 'win32' || !fs.existsSync(PEBBLE) || !fs.existsSync(CHALL)) {
    console.log('Pebble is not here (' + BIN + '), so the orders against it are skipped.')
    return
  }
  for (const p of PORTS) if (!(await portFree(p))) throw new Error('port ' + p + ' is taken: a collision with another run, not a bug')
  console.log('The certificate service\'s options against the local Pebble test authority')
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-issue-pebble-'))
  const procs = []
  let log = null
  try {
    execFileSync(findOpenssl(), ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
      '-keyout', path.join(tmp, 'key.pem'), '-out', path.join(tmp, 'cert.pem'), '-days', '1', '-subj', '/CN=pebble-local',
      '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { stdio: 'ignore' })
    fs.writeFileSync(path.join(tmp, 'pebble.json'), JSON.stringify({ pebble: {
      listenAddress: '127.0.0.1:9631', managementListenAddress: '127.0.0.1:9632',
      certificate: path.join(tmp, 'cert.pem'), privateKey: path.join(tmp, 'key.pem'),
      httpPort: 9635, tlsPort: 9636, ocspResponderURL: '', externalAccountBindingRequired: false,
    } }))
    const env = Object.assign({}, process.env, { PEBBLE_VA_NOSLEEP: '1', PEBBLE_WFE_NONCEREJECT: '0', PEBBLE_AUTHZREUSE: '100' })
    log = fs.openSync(path.join(tmp, 'servers.log'), 'a')
    procs.push(spawn(CHALL, ['-dnsserver', DNS_AT, '-management', '127.0.0.1:9634', '-http01', '', '-https01', '',
      '-tlsalpn01', '', '-doh', '', '-defaultIPv4', '127.0.0.1', '-defaultIPv6', ''], { cwd: tmp, env, stdio: ['ignore', log, log] }))
    procs.push(spawn(PEBBLE, ['-config', path.join(tmp, 'pebble.json'), '-dnsserver', DNS_AT], { cwd: tmp, env, stdio: ['ignore', log, log] }))
    acme.axios.defaults.httpsAgent = new https.Agent({ ca: fs.readFileSync(path.join(tmp, 'cert.pem')) })
    acme.axios.defaults.acmeSettings.retryMaxAttempts = 0
    acme.axios.defaults.timeout = 60000
    for (let i = 0; ; i++) {
      try { await acme.axios.get(DIRECTORY); break } catch (e) { if (i > 50) throw e; await sleep(200) }
    }
    for (let i = 0; ; i++) {
      try { await mgmt('/clear-txt', { host: 'nothing.test.' }); break } catch (e) { if (i > 50) throw e; await sleep(200) }
    }

    let lie = false
    const told = new Map()
    const adapter = {
      async createTxt(n, v) { told.set(n, v); await mgmt('/set-txt', { host: n + '.', value: lie ? 'not-the-value' : v }) },
      async removeTxt(n) { told.delete(n); await mgmt('/clear-txt', { host: n + '.' }) },
    }
    const txtWait = { servers: [DNS_AT], everyMs: 200, timeoutMs: 20000 }
    const lyingWait = { resolvers: [async (n) => (told.has(n) ? [told.get(n)] : [])], everyMs: 50, timeoutMs: 5000 }
    const accountKey = await newKey()
    const accountUrl = await ensureAccount({ directoryUrl: DIRECTORY, accountKey })
    const reader = new acme.Client({ directoryUrl: DIRECTORY, accountKey, accountUrl })
    const readAuthz = async (url) => (await reader.getAuthorizations({ authorizations: [url] }))[0].status
    const pcKey = await newKey()
    const [, csrBuf] = await acme.crypto.createCsr({ altNames: [NAME] }, pcKey)
    const csr = String(csrBuf)
    const pub = (k) => require('crypto').createPublicKey(k).export({ format: 'der', type: 'spki' }).toString('base64')
    const base = { directoryUrl: DIRECTORY, accountKey, accountUrl, name: NAME, dns: adapter }

    const hook1 = []
    const r1 = await issue(Object.assign({ csr, deactivate: true, takenCheck: true, txtWait, onAuthz: async (u, s) => { hook1.push([u, s]) } }, base))
    check('an order from a CSR: a certificate for exactly ' + NAME + ' with the CSR\'s key', JSON.stringify(r1.names) === JSON.stringify([NAME]) && pub(acme.crypto.splitPemChain(r1.cert)[0]) === pub(pcKey))
    check('onAuthz got the fresh authorization as pending', hook1.length === 1 && hook1[0][1] === 'pending')
    check('deactivated after the success: its URL, nothing failed', JSON.stringify(r1.deactivated) === JSON.stringify([hook1[0][0]]) && r1.deactivateFailed.length === 0 && !r1.reused)
    check('... and Pebble reads it as deactivated', (await readAuthz(hook1[0][0])) === 'deactivated')

    const hook2 = []
    const r2 = await issue(Object.assign({ csr, txtWait, onAuthz: async (u, s) => { hook2.push([u, s]) } }, base))
    check('a new order for the same name after deactivation: a new authorization, pending, a fresh check', hook2.length === 1 && hook2[0][1] === 'pending' && hook2[0][0] !== hook1[0][0] && !r2.reused)

    const hook3 = []
    const r3 = await issue(Object.assign({ csr, deactivate: true, txtWait, onAuthz: async (u, s) => { hook3.push([u, s]) } }, base))
    check('without deactivation the next order reuses the check: onAuthz with valid, reused: true', hook3.length === 1 && hook3[0][1] === 'valid' && r3.reused === true)
    check('... and the reused one is deactivated after the certificate', JSON.stringify(r3.deactivated) === JSON.stringify([hook3[0][0]]) && (await readAuthz(hook3[0][0])) === 'deactivated')
    const hook4 = []
    await issue(Object.assign({ csr, txtWait, onAuthz: async (u, s) => { hook4.push([u, s]) } }, base))
    check('... after which a new order is pending again', hook4.length === 1 && hook4[0][1] === 'pending')
    await issue(Object.assign({ csr, deactivate: true, txtWait }, base)).catch(() => {})

    lie = true
    const hook5 = []
    let e5 = null
    try { await issue(Object.assign({ csr, deactivate: true, txtWait: lyingWait, onAuthz: async (u, s) => { hook5.push([u, s]) } }, base)) } catch (e) { e5 = e }
    lie = false
    check('a failed challenge: code challenge, with the CA\'s problem type', !!e5 && e5.code === 'challenge' && typeof e5.caType === 'string' && e5.noAnswer === false, e5 && JSON.stringify([e5.code, e5.caType, e5.httpStatus]))
    console.log('    (Pebble\'s answer: caType ' + (e5 && e5.caType) + ', httpStatus ' + (e5 && e5.httpStatus) + ')')
    check('... no deactivation sent for the invalid authorization: both lists empty', !!e5 && e5.deactivated.length === 0 && e5.deactivateFailed.length === 0)
    check('... and Pebble reads it as invalid', hook5.length === 1 && (await readAuthz(hook5[0][0])) === 'invalid')

    const [, otherCsr] = await acme.crypto.createCsr({ altNames: ['*.other2345672345.example.test'] }, pcKey)
    const hook6 = []
    let e6 = null
    try { await issue(Object.assign({ csr: String(otherCsr), deactivate: true, txtWait, onAuthz: async (u, s) => { hook6.push([u, s]) } }, base)) } catch (e) { e6 = e }
    check('a finalize the CA refuses after a passed challenge: code finalize with its type and status', !!e6 && e6.code === 'finalize' && typeof e6.caType === 'string' && e6.httpStatus >= 400, e6 && JSON.stringify([e6.code, e6.caType, e6.httpStatus]))
    console.log('    (Pebble\'s answer: caType ' + (e6 && e6.caType) + ', httpStatus ' + (e6 && e6.httpStatus) + ')')
    check('... the passed check is deactivated anyway', !!e6 && e6.deactivated.length === 1 && hook6.length === 1 && e6.deactivated[0] === hook6[0][0] && (await readAuthz(hook6[0][0])) === 'deactivated')
  } finally {
    await Promise.all(procs.map((p) => new Promise((res) => { if (p.exitCode !== null) return res(); p.once('exit', res); p.kill() })))
    if (log !== null) fs.closeSync(log)
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
  }
}

main().then(finish, (e) => { console.error('FAIL', e && (e.stack || e)); check('the orders against Pebble ran to the end', false, String(e && e.message)); finish() })
