const w = require('./world')
const fs = require('fs')
const http = require('http')
const path = require('path')
const fake = require('./fake-vscode')
const H = require('./disable-help')
const { check } = w

const V = '0.1.0'
const RESERVED = [7311, 7312, 8821, 8822, 7481, 7482, 9391, 8832, 7492, 9396]

function standIn() {
  const s = { mode: 'answer', asked: [] }
  s.server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      s.asked.push(req.method + ' ' + req.url)
      if (s.mode === 'down') { req.socket.destroy(); return }
      const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)) }
      if (req.method === 'POST' && req.url === '/v1/forget') return s.mode === 'refuse' ? send(403, { error: 'blocked' }) : send(200, { ok: true })
      send(503, { error: 'busy', retry: 3600 })
    })
  })
  return new Promise((resolve) => s.server.listen(0, '127.0.0.1', () => { s.port = s.server.address().port; resolve(s) }))
}

function svcAccess(port) {
  require(H.hubSrc('pipe/identity.js')).ensureIdentity(H.PIPE)
  fs.writeFileSync(path.join(H.PIPE, 'config.json'), JSON.stringify({ mode: 'service', enabled: true, issuer: 'http://127.0.0.1:' + port, domain: 'pipe.test', relay: 'wss://relay.localhost:1', label: 'abcdefghijklmnopqrstuvwxyz' }, null, 2))
}
const forgets = (s) => s.asked.filter((a) => a === 'POST /v1/forget').length

async function nextStart() {
  fake.clear()
  const win = fake.window({ version: V })
  const r = await win.ready
  win.close()
  return { r, said: fake.messages.map((m) => m.text) }
}

async function main() {
  const S = await standIn()
  check('the stand-in service listens on a port of the test\'s own', !RESERVED.includes(S.port) && S.port !== w.PORT && S.port !== w.PROXY)
  H.ownSettings()
  const L = H.lifeOf(V)
  check('set up', (await L.setup()).result === 'done')
  svcAccess(S.port)
  H.addDevices()

  console.log('-- ticked, the service answers: deleted --')
  const steps = []
  const d1 = await L.disable({ deleteRecord: true, onStep: (s) => steps.push(s.step + ':' + s.state) })
  check('done, the record step done, not kept', d1.result === 'done' && d1.kept === false && steps.includes('record:done') && forgets(S) === 1, JSON.stringify(d1) + steps.join())
  check('this PC\'s Remote access settings are gone, the record says deleted, no wish left', !fs.existsSync(path.join(H.PIPE, 'config.json')) && H.rec().disabled.kept === false && !H.rec().disabled.deleteAsked)
  const want = await H.picture()

  for (const step of ['record', 'hooks']) {
    console.log('-- ticked, ended for real as the ' + step + ' step starts, then the next start of VS Code --')
    const on = await L.turnOn()
    svcAccess(S.port)
    H.addDevices()
    check(step + ': on again with Remote access and devices', on.result === 'done' && H.accessOn() === true && H.deviceCount() === 2, JSON.stringify(on))
    const n0 = forgets(S)
    const c = await H.cutOff(V, 'disable', step, 'running', true)
    check(step + ': the window\'s process ended there; the wish to delete is in the record', c.code === 9 && H.rec().disabled.deleteAsked === true && H.rec().disabled.finished === false, c.out + JSON.stringify(H.rec().disabled))
    check(step + ': nothing can connect: Remote access off', H.accessOn() !== true)
    const n = await nextStart()
    check(step + ': the next start finishes it, quietly, the delete done (asked once in all)', n.r && n.r.finished === true && n.said.length === 0 && forgets(S) === n0 + 1, JSON.stringify(n) + ' asked ' + (forgets(S) - n0))
    const got = await H.picture()
    check(step + ': the end is the same as a ticked Disable never cut off', JSON.stringify(got) === JSON.stringify(want), JSON.stringify(got) + ' <> ' + JSON.stringify(want))
  }

  console.log('-- ticked, the service refuses --')
  await L.turnOn()
  svcAccess(S.port)
  S.mode = 'refuse'
  const r2 = []
  const d2 = await L.disable({ deleteRecord: true, onStep: (s) => r2.push(s) })
  const rs = r2.find((s) => s.step === 'record' && s.state !== 'running')
  check('partly: the record step failed, with the service\'s answer in its sentence', d2.result === 'partly' && d2.failed.join() === 'record' && rs.state === 'failed' && /could not be asked to forget this PC \(blocked\)/.test(rs.text), JSON.stringify(rs))
  check('kept, the wish remembered, not finished; the other steps done', d2.kept === true && H.rec().disabled.kept === true && H.rec().disabled.deleteAsked === true && H.rec().disabled.finished === false &&
    H.accessOn() === false && !(await w.busy()) && !H.ourHooks() && !w.shortcut(), JSON.stringify(H.rec().disabled))

  console.log('-- not ticked this time, the service cannot be reached --')
  S.mode = 'down'
  const r3 = []
  const d3 = await L.disable({ onStep: (s) => r3.push(s) })
  const rs3 = r3.find((s) => s.step === 'record' && s.state !== 'running')
  check('the remembered delete is tried again; not reached: failed, partly, still kept and wished', !!rs3 && rs3.state === 'failed' && d3.result === 'partly' && d3.kept === true && H.rec().disabled.deleteAsked === true, JSON.stringify(rs3) + JSON.stringify(d3))
  check('its sentence does not say it was deleted', !!rs3 && !/forgot this PC/.test(rs3.text || ''), rs3 && rs3.text)

  console.log('-- the service answers again: the next start of VS Code does the delete --')
  S.mode = 'answer'
  const n0 = forgets(S)
  const n = await nextStart()
  check('finished quietly, the delete done: not kept, no wish, settings gone', n.r && n.r.finished === true && n.said.length === 0 && forgets(S) === n0 + 1 && H.rec().disabled.kept === false &&
    !H.rec().disabled.deleteAsked && !fs.existsSync(path.join(H.PIPE, 'config.json')), JSON.stringify(n) + JSON.stringify(H.rec().disabled))
  const t = await L.turnOn()
  check('Turn on: the Hub runs, Remote access needs a whole new setup', t.result === 'done' && t.needsSetup === true && t.remote === 'needs-setup' && !!(await w.hubStatus()), JSON.stringify(t))

  await w.stopHub()
  S.server.close()
  w.done()
}

main().catch(async (e) => { console.error(e); try { await w.stopHub() } catch {  } process.exit(1) })
