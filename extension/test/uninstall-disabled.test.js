const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')

const TMP = path.join(w.WORLD, 'tmp')
fs.mkdirSync(TMP, { recursive: true })
process.env.TEMP = TMP
process.env.TMP = TMP
const fake = require('./fake-vscode')
const un = require('../scripts/uninstall')
const copy = require('../lib/copy')
const { places } = require('../lib/places')
const { createLife } = require('../lib/life')
const { check } = w

const LOG = path.join(TMP, 'awaydesk-uninstall.log')
const MARKER = path.join(w.ROOT, 'uninstall.json')
const PIPE = path.join(w.DATA, 'pipe')
const readLog = () => { try { return fs.readFileSync(LOG, 'utf8') } catch { return '' } }
const rec = () => copy.readCurrent(path.join(w.ROOT, 'current.json'))

function standIn() {
  const s = { asked: [] }
  s.server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      s.asked.push(req.method + ' ' + req.url)
      if (req.method === 'POST' && req.url === '/v1/forget') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true })); return }
      res.writeHead(404).end()
    })
  })
  s.forgets = () => s.asked.filter((x) => x === 'POST /v1/forget').length
  s.ready = new Promise((resolve) => s.server.listen(0, '127.0.0.1', () => { s.port = s.server.address().port; resolve() }))
  return s
}

async function setUp() {
  const win = fake.window()
  await win.ready
  const r = await fake.setUpPc()
  win.close()
  return r.result === 'done' && !!(await w.hubStatus())
}

function serviceAccess(port) {
  require(path.join(w.BUNDLE, 'hub', 'src', 'pipe', 'identity.js')).ensureIdentity(PIPE)
  fs.writeFileSync(path.join(PIPE, 'config.json'), JSON.stringify({ mode: 'service', enabled: true, issuer: 'http://127.0.0.1:' + port, domain: 'pipe.test', relay: 'wss://relay.pipe.test', label: 'abcdefghijklmnopqrstuvwxyz' }, null, 2))
}

const lifeNow = () => createLife(places({ version: '0.1.0', extensionPath: w.BUNDLE }), { startWaitMs: 30000 })

async function main() {
  const svc = standIn()
  await svc.ready

  console.log('-- disabled, the record kept, then uninstalled --')
  check('(set up)', await setUp())
  serviceAccess(svc.port)
  let d = await lifeNow().disable({ deleteRecord: false })
  check('(disabled, the record kept, the Hub stopped, the service not asked)', d.result === 'done' && rec().disabled.kept === true && !(await w.busy()) && svc.forgets() === 0, JSON.stringify(d))
  fs.rmSync(LOG, { force: true })
  const a = await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('the uninstall asks the service to forget this PC, with the Hub stopped', svc.forgets() === 1 && /phone-access/.test(readLog()), svc.asked.join() + ' ' + readLog())
  check('and removes the rest as usual', !!a.result && !fs.existsSync(w.ROOT) && !fs.existsSync(w.DATA), JSON.stringify(a.result))

  console.log('-- disabled, the record kept, an uninstall cut off: the Hub\'s finisher --')
  check('(set up)', await setUp())
  serviceAccess(svc.port)
  d = await lifeNow().disable({ deleteRecord: false })
  check('(disabled, the record kept, no start at sign-in left)', d.result === 'done' && rec().disabled.kept === true && !w.shortcut() && !(await w.busy()))
  fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: path.join(os.homedir(), '.vscode', 'extensions', 'clumsyboss.awaydesk-0.1.0-win32-x64') }))
  fs.rmSync(LOG, { force: true })
  const hubDir = path.join(w.ROOT, rec().version, 'hub')
  cp.spawnSync(process.execPath, [path.join(hubDir, 'src', 'launch.js')], { cwd: hubDir, encoding: 'utf8', windowsHide: true, timeout: 60000 })
  const end = await w.until(() => /Result: \w+\./.test(readLog()), 120000)
  check('the finisher asks the service to forget this PC too', !!end && svc.forgets() === 2 && /Ran the Hub's remove\.js/.test(readLog()), svc.asked.join() + ' ' + readLog())
  await w.until(() => !fs.existsSync(w.ROOT), 30000)
  check('(everything removed)', !fs.existsSync(w.DATA) && !(await w.busy()))

  console.log('-- disabled with the record deleted, then uninstalled --')
  check('(set up)', await setUp())
  serviceAccess(svc.port)
  d = await lifeNow().disable({ deleteRecord: true })
  check('Disable with the box ticked asks the service once and counts the record as deleted', d.result === 'done' && rec().disabled.kept === false && svc.forgets() === 3 && !fs.existsSync(path.join(PIPE, 'config.json')), JSON.stringify(d) + ' ' + svc.asked.join())
  fs.rmSync(LOG, { force: true })
  await un.removeNow({ extensionPath: w.BUNDLE, logFile: LOG })
  check('the uninstall does not ask the service a second time', svc.forgets() === 3 && /phone-access: fine/.test(readLog()), svc.asked.join() + ' ' + readLog())
  check('and removes everything', !fs.existsSync(w.ROOT) && !fs.existsSync(w.DATA) && !(await w.busy()))

  svc.server.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
