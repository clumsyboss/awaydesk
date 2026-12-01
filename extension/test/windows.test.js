const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const copy = require('../lib/copy')
const fake = require('./fake-vscode')
const { check } = w

function windows(n, version) {
  const at = Date.now() + 1500
  return Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const c = cp.spawn(process.execPath, [path.join(__dirname, 'window-child.js'), version, String(at)], { env: process.env, windowsHide: true })
    let outText = ''
    c.stdout.on('data', (d) => { outText += d })
    c.stderr.on('data', (d) => { outText += d })
    c.on('close', () => {
      const line = outText.split(/\r?\n/).find((l) => l.startsWith('RESULT '))
      resolve(line ? JSON.parse(line.slice(7)) : { result: 'crashed', out: outText.slice(0, 800) })
    })
  })))
}

const count = (rs, what) => rs.filter((r) => r.result === what).length

async function main() {
  console.log('-- set up at 0.1.0, then the Hub stopped --')
  const w0 = fake.window({ version: '0.1.0' })
  await w0.ready
  const r0 = await fake.setUpPc()
  check('set up', r0.result === 'done')
  w0.close()
  await w.stopHub()

  console.log('-- three windows start at once, the Hub not running --')
  const a = await windows(3, '0.1.0')
  const st = await w.hubStatus()
  check('one window starts the Hub, the other two find it running', count(a, 'started') === 1 && count(a, 'running') === 2, JSON.stringify(a))
  check('one Hub runs, from the copy', st && st.hub.folder === path.join(w.ROOT, '0.1.0', 'hub'))
  check('no window says anything', a.every((r) => r.messages.length === 0), JSON.stringify(a.map((r) => r.messages)))

  console.log('-- three windows of the updated extension start at once --')
  const b = await windows(3, '0.1.1')
  const st2 = await w.hubStatus()
  check('one window updates, the other two wait for it and then find the new Hub running', count(b, 'updated') === 1 && count(b, 'running') === 2 &&
    b.filter((r) => r.result === 'running').every((r) => r.waited === true), JSON.stringify(b.map((r) => ({ result: r.result, waited: r.waited }))))
  check('the new Hub runs, once, from the 0.1.1 copy', st2 && st2.hub.folder === path.join(w.ROOT, '0.1.1', 'hub'))
  check('one copy made, the old one gone, nothing half-made, no lock left', fs.readdirSync(w.ROOT).sort().join() === '0.1.1,current.json', fs.readdirSync(w.ROOT).join())
  check('current.json records 0.1.1', copy.readCurrent(path.join(w.ROOT, 'current.json')).version === '0.1.1')

  console.log('-- the lock --')
  const { withLock } = require('../lib/lock')
  const dir = path.join(w.WORLD, 'lockdir')
  const order = []
  await Promise.all([
    withLock(dir, async () => { order.push('a+'); await w.sleep(300); order.push('a-') }),
    w.sleep(50).then(() => withLock(dir, async () => { order.push('b+'); order.push('b-') })),
  ])
  check('a second taker waits for the first to finish', order.join() === 'a+,a-,b+,b-' && !fs.existsSync(dir), order.join())
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: 999999, id: 'x', at: Date.now() }))
  const t = Date.now()
  const r = await withLock(dir, async () => 'taken')
  check('a lock left by a window that is gone is taken over at once', r.value === 'taken' && Date.now() - t < 2000 && !fs.existsSync(dir))
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, id: 'y', at: Date.now() - 10 * 60 * 1000 }))
  const r2 = await withLock(dir, async () => 'old')
  check('a lock older than five minutes is taken over', r2.value === 'old')
  const long = []
  await Promise.all([
    withLock(dir, async () => { long.push('a+'); await w.sleep(1200); long.push('a-') }, { staleMs: 300 }),
    w.sleep(100).then(() => withLock(dir, async () => { long.push('b+'); long.push('b-') }, { staleMs: 300, waitMs: 10000 })),
  ])
  check('work that runs longer than the stale time keeps the lock until it ends', long.join() === 'a+,a-,b+,b-', long.join())
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'owner.json'), JSON.stringify({ pid: process.pid, id: 'z', at: Date.now() }))
  let err = null
  try { await withLock(dir, async () => 'never', { waitMs: 500 }) } catch (e) { err = e }
  check('a lock held for too long gives up with a plain sentence', err && err.code === 'LOCKED' && /Another VS Code window/.test(err.message) && fs.existsSync(dir))
  fs.rmSync(dir, { recursive: true, force: true })

  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
