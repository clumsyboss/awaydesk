const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')

const TMP = path.join(w.WORLD, 'tmp')
fs.mkdirSync(TMP, { recursive: true })
process.env.TEMP = TMP
process.env.TMP = TMP
const fake = require('./fake-vscode')
const { check } = w

const LOG = path.join(TMP, 'awaydesk-uninstall.log')
const MARKER = path.join(w.ROOT, 'uninstall.json')
const STEPS = ['phone-access', 'stop', 'sharing', 'https', 'hooks', 'data']
const readLog = () => { try { return fs.readFileSync(LOG, 'utf8') } catch { return '' } }
const hooksIn = () => { try { return fs.readFileSync(w.SETTINGS, 'utf8').includes('127.0.0.1:' + w.PORT + '/') } catch { return false } }
const all = async () => !(await w.busy()) && !hooksIn() && !w.shortcut() && !fs.existsSync(w.DATA) && !fs.existsSync(w.ROOT)

const started = []
process.on('exit', () => { for (const c of started) { try { c.kill() } catch {  } } })

async function setUp() {
  const win = fake.window()
  await win.ready
  const r = await fake.setUpPc()
  win.close()
  return r.result === 'done' && !!(await w.hubStatus())
}

function cutAfter(after) {
  const copy = path.join(w.ROOT, '0.1.0')
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env, { AWAYDESK_CUT_AFTER: after })
    const child = cp.spawn(path.join(copy, 'node', 'node.exe'), ['-r', path.join(__dirname, 'cut-child.js'), path.join(copy, 'hub', 'src', 'remove.js'), '--yes', '--json'], { cwd: path.join(copy, 'hub'), env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
    started.push(child)
    const seen = []
    let out = ''
    child.stdout.on('data', (d) => {
      out += d
      const lines = out.split('\n')
      out = lines.pop()
      for (const l of lines) {
        let s = null
        try { s = JSON.parse(l) } catch { continue }
        seen.push(s.step)
      }
    })
    child.on('exit', () => resolve(seen))
  })
}

function signIn() {
  const sc = w.shortcut()
  if (!sc || !sc.target) return false
  cp.spawnSync(sc.target, [sc.args.replace(/^"|"$/g, '')], { cwd: sc.cwd, windowsHide: true, timeout: 60000 })
  return true
}

async function main() {
  for (const after of STEPS) {
    console.log('-- cut off after ' + after + ' --')
    check('(set up, the Hub running)', await setUp())
    fs.rmSync(LOG, { force: true })
    fs.writeFileSync(MARKER, JSON.stringify({ at: new Date().toISOString(), extension: path.join(w.WORLD, 'gone', 'clumsyboss.awaydesk-0.1.0-win32-x64') }))
    const seen = await cutAfter(after)
    check('remove.js ended after ' + after + ' (got as far as ' + seen[seen.length - 1] + '), and the start at sign-in is still there', seen[seen.length - 1] === after && !!w.shortcut(),
      seen.join())
    check('the next sign-in starts the copy, which finds the note', signIn())
    const end = await w.until(() => /Result: \w+\./.test(readLog()), 120000)
    const t = readLog()
    check('and finishes the removal: done, every step fine', !!end && /Result: done\./.test(t) && !/NOT DONE/.test(t), t)
    check('everything is gone: the Hub, its hooks, start at sign-in, data folder, Awaydesk\'s folder with the note', !!(await w.until(all, 30000)),
      (fs.existsSync(w.ROOT) ? fs.readdirSync(w.ROOT).join(', ') : 'folder gone') + ' ' + t)
  }
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
