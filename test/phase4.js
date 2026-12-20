const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const { spawn } = require('child_process')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_PHASE4_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const { PcAccess, PcScreen, Pictures, powershell, SCRIPTS, CLIP_MAX, CLIP_SET_MAX } = require('../src/pc')
const { Actions, looksLong, readScripts, cleanEnv, okName, processStart } = require('../src/actions')
const WIN = process.platform === 'win32'
const RUNTIME_NPM = process.versions.electron && WIN
  ? { npmCli: null, npmCmd: (() => { try { return require('child_process').execFileSync('where', ['npm.cmd'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null } catch { return null } })() }
  : {}

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 3000)
  for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) return null; await sleep(20) }
}
async function refusal(fn) {
  try { await fn(); return null } catch (e) { return e && e.message ? e.message : String(e) }
}
function rawGet(port, p, headers) {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    }).on('error', reject)
  })
}
const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text) }
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('made-up picture')])
const NASTY = 'it\'s "quoted" `backticks` $(New-Item -Path "' + 'MARKER' + '") $env:PATH %PATH% %COMSPEC% & calc | more ; del x > out < in ^ !x!\r\n' +
  'second line\nthird \'line\' with emoji \u{1F600} and éè and a tab\there\n\n'

function fakeRunner(answer) {
  const calls = []
  const run = async (script, opts) => { calls.push({ script, opts: opts || {} }); return answer(script, opts || {}) }
  run.calls = calls
  return run
}

async function main() {
  const H = fs.realpathSync.native(os.homedir())
  const DATA = path.join(H, '.claude-hub')

  console.log('the switches')
  {
    const f = path.join(H, 'access-test', 'pc-access.json')
    const a = new PcAccess(f)
    check('defaults: screen off, clipboard on, scripts off', JSON.stringify(a.get()) === JSON.stringify({ screen: false, clipboard: true, actions: false, clipboardPipe: false }))
    const changed = a.set({ screen: true, actions: 'yes', other: true })
    check('only true/false for the three known switches is taken', JSON.stringify(changed) === JSON.stringify({ screen: true }) && a.on('screen') && !a.on('actions'))
    check('kept in pc-access.json', new PcAccess(f).on('screen') === true)
    check('nothing changed: the file is not written', (() => { fs.rmSync(f); a.set({ screen: true }); return !fs.existsSync(f) })())
  }

  console.log('screen glance and clipboard, through a fake PowerShell')
  {
    const access = new PcAccess(path.join(H, 'pc1', 'pc-access.json'))
    let mode = 'ok'
    const run = fakeRunner((script, opts) => {
      if (mode === 'fail') throw new Error('made-up failure')
      if (script === SCRIPTS.SCREEN_LIST) return { stdout: '[{"id":"1","width":2560,"height":1440,"primary":true},{"id":"2","width":1920,"height":1080,"primary":false}]' }
      if (script === SCRIPTS.SCREEN_SHOT) { fs.writeFileSync(opts.env.HUB_PC_OUT, PNG); return { stdout: JSON.stringify({ width: 2560, height: 1440, black: mode === 'black' }) } }
      if (script === SCRIPTS.CLIP_GET) {
        if (mode === 'image') { fs.writeFileSync(opts.env.HUB_PC_OUT, PNG); return { stdout: '{"kind":"image","width":10,"height":20}' } }
        if (mode === 'empty') return { stdout: '{"kind":"empty"}' }
        if (mode === 'big') return { stdout: JSON.stringify({ kind: 'text', b64: Buffer.from('é'.repeat(CLIP_MAX)).toString('base64'), cut: false }) }
        return { stdout: JSON.stringify({ kind: 'text', b64: Buffer.from(NASTY, 'utf8').toString('base64'), cut: false }) }
      }
      if (script === SCRIPTS.CLIP_SET) return { stdout: '' }
      throw new Error('unknown script')
    })
    const pc = new PcScreen({ access, dir: path.join(H, 'pc1', 'pictures'), run, windows: true, shotEveryMs: 300, clipEveryMs: 0 })
    access.set({ clipboard: false })
    for (const [name, fn] of [['screenList', () => pc.screenList()], ['screenShot', () => pc.screenShot('d1')], ['clipGet', () => pc.clipGet()], ['clipSet', () => pc.clipSet('x')]]) {
      check('turned off: ' + name + ' answers "Turned off in Settings"', await refusal(fn) === 'Turned off in Settings')
    }
    check('turned off: PowerShell never ran', run.calls.length === 0)
    access.set({ screen: true, clipboard: true })

    const list = await pc.screenList()
    check('screenList: ids, plain names, sizes, main screen', list.screens.length === 2 && list.screens[0].name === 'Screen 1 (main)' && list.screens[1].id === '2' && list.screens[1].width === 1920)
    const shot = await pc.screenShot('d1', 'all')
    check('screenShot: an id, size and time', /^[a-f0-9]{32}$/.test(shot.id) && shot.width === 2560 && typeof shot.takenAt === 'number' && !shot.black)
    check('screenShot: the screen and where the picture goes passed in the environment, the picture in the hub\'s folder',
      run.calls.at(-1).opts.env.HUB_PC_SCREEN === 'all' && run.calls.at(-1).opts.env.HUB_PC_OUT.startsWith(path.join(H, 'pc1', 'pictures')))
    check('screenShot: the picture is kept', fs.readFileSync(pc.pictures.get('screen', shot.id)).equals(PNG))
    check('a screen picture isn\'t a clipboard picture', pc.pictures.get('clip', shot.id) === null)
    check('one picture per device per 2 s (here 300 ms)', /Wait a moment/.test(await refusal(() => pc.screenShot('d1', '1'))))
    check('another device isn\'t held up', !!(await pc.screenShot('d2', '1')))
    await sleep(320)
    check('a screen id that isn\'t one: refused before PowerShell', /no such screen/.test(await refusal(() => pc.screenShot('d1', '1; calc'))) && run.calls.at(-1).opts.env.HUB_PC_SCREEN === '1')
    const slow = fakeRunner(async (script, opts) => { await sleep(150); fs.writeFileSync(opts.env.HUB_PC_OUT, PNG); return { stdout: '{"width":1,"height":1,"black":false}' } })
    const pc2 = new PcScreen({ access, dir: path.join(H, 'pc2'), run: slow, windows: true, shotEveryMs: 0 })
    const both = await Promise.allSettled([pc2.screenShot('a'), pc2.screenShot('b')])
    check('one picture at a time', both[0].status === 'fulfilled' && both[1].status === 'rejected' && /busy/.test(both[1].reason.message))
    pc2.close()
    mode = 'black'
    const black = await pc.screenShot('d3')
    check('a black picture (locked PC, security prompt) says so plainly', black.black === true && /locked/.test(black.note))
    mode = 'fail'
    await sleep(320)
    check('a failed picture says so plainly, nothing kept', /locked, or showing a security prompt/.test(await refusal(() => pc.screenShot('d1'))))
    check('not on Windows: says so', /only on a Windows PC/.test(await refusal(() => new PcScreen({ access, dir: path.join(H, 'pc3'), run, windows: false }).screenList())))

    mode = 'ok'
    const text = await pc.clipGet()
    check('clipGet text: comes back unchanged', text.kind === 'text' && text.text === NASTY && !text.cut)
    mode = 'big'
    const big = await pc.clipGet()
    check('clipGet: at most 1 MB, cut flag, no half character', big.cut === true && Buffer.byteLength(big.text) <= CLIP_MAX && !big.text.includes('�'))
    mode = 'image'
    const img = await pc.clipGet()
    check('clipGet picture: an id for /clip/<id>.png', img.kind === 'image' && pc.pictures.get('clip', img.id) && img.width === 10)
    mode = 'empty'
    check('clipGet empty', (await pc.clipGet()).kind === 'empty')

    mode = 'ok'
    run.calls.length = 0
    await pc.clipSet(NASTY)
    const c = run.calls[0]
    check('clipSet: the text goes on stdin, unchanged', c.opts.stdin === NASTY)
    check('clipSet: the script is the fixed one, nothing of the text in it or the environment', c.script === SCRIPTS.CLIP_SET && !JSON.stringify(c.opts.env || {}).includes('quoted'))
    check('clipSet: more than 200 KB refused, plainly', /too long.*200 KB/.test(await refusal(() => pc.clipSet('x'.repeat(CLIP_SET_MAX + 1)))) && !!(await pc.clipSet('x'.repeat(CLIP_SET_MAX))))
    check('clipSet: nothing refused', /nothing to copy/.test(await refusal(() => pc.clipSet(''))) && /nothing to copy/.test(await refusal(() => pc.clipSet({ text: 'x' }))))
    pc.close()
    check('pictures are deleted on close', fs.readdirSync(path.join(H, 'pc1', 'pictures')).length === 0)

    const pics = new Pictures(path.join(H, 'pc4'), { keepMs: 100 })
    const { id, p } = pics.make('screen')
    fs.writeFileSync(p.file, PNG)
    pics.keep(id, p)
    check('a picture is there at first', pics.get('screen', id) === p.file)
    await sleep(150)
    check('after its time: gone, file deleted', pics.get('screen', id) === null && !fs.existsSync(p.file))
    check('an id of the wrong shape: nothing', pics.get('screen', '../x') === null)
    pics.close()
  }

  console.log('screen glance and clipboard on a Mac, through fake system programs')
  {
    const { MAC, MAC_CLIP_IMAGE, macScreens, sipsSize } = require('../src/pc')
    const access = new PcAccess(path.join(H, 'pcm', 'pc-access.json'))
    access.set({ screen: true, clipboard: true })
    let mode = 'ok'
    const PROFILE = JSON.stringify({ SPDisplaysDataType: [{ spdisplays_ndrvs: [
      { _name: 'Side', _spdisplays_pixels: '1920 x 1080' },
      { _name: 'Built-in', _spdisplays_pixels: '3024 x 1964', spdisplays_main: 'spdisplays_yes' }] }] })
    let size = { w: 3024, h: 1964 }
    const realCalls = []
    const execWithArgs = async (file, args, opts) => {
      const o = opts || {}
      realCalls.push({ file, args, opts: o })
      if (mode === 'fail') throw new Error('made-up failure')
      if (file === MAC.profiler) return { stdout: PROFILE }
      if (file === MAC.screencapture) { fs.writeFileSync(args.at(-1), PNG); return { stdout: '' } }
      if (file === MAC.sips && args[0] === '-Z') { const k = Number(args[1]) / Math.max(size.w, size.h); size = { w: Math.round(size.w * k), h: Math.round(size.h * k) }; return { stdout: '' } }
      if (file === MAC.sips) return { stdout: args.at(-1) + '\n  pixelWidth: ' + size.w + '\n  pixelHeight: ' + size.h + '\n' }
      if (file === MAC.osascript) { if (mode === 'image') { fs.writeFileSync(o.env.HUB_PC_OUT, PNG); return { stdout: 'image\n' } } return { stdout: 'none\n' } }
      if (file === MAC.pbpaste) return { stdout: mode === 'empty' ? '' : NASTY }
      if (file === MAC.pbcopy) return { stdout: '' }
      throw new Error('unknown program ' + file)
    }
    const ps = fakeRunner(() => { throw new Error('PowerShell on a Mac') })
    const pc = new PcScreen({ access, dir: path.join(H, 'pcm', 'pictures'), run: ps, exec: execWithArgs, platform: 'darwin', shotEveryMs: 0, clipEveryMs: 0 })
    const list = await pc.screenList()
    check('Mac: screens from system_profiler, the main one first as screencapture counts them',
      list.screens.length === 2 && list.screens[0].name === 'Screen 1 (main)' && list.screens[0].width === 3024 && list.screens[1].id === '2' && list.screens[1].width === 1920)
    check('Mac: macScreens of nothing readable is an empty list', macScreens('not json').length === 0 && macScreens('{}').length === 0)
    check('Mac: sipsSize reads sips', sipsSize('x\n  pixelWidth: 12\n  pixelHeight: 34\n').width === 12 && sipsSize('').height === 0)
    const shot = await pc.screenShot('d1', '2')
    const capture = realCalls.find((c) => c.file === MAC.screencapture)
    check('Mac: screencapture by full path, silent, one screen with -D, into the hub\'s folder',
      capture && capture.args.join(' ').startsWith('-x -t png -D 2 ') && capture.args.at(-1).startsWith(path.join(H, 'pcm', 'pictures')))
    check('Mac: a picture larger than 2560 is made smaller by sips -Z, its size the new one', shot.width === 2560 && shot.height === Math.round(1964 * 2560 / 3024) && realCalls.some((c) => c.file === MAC.sips && c.args[0] === '-Z' && c.args[1] === '2560'))
    check('Mac: the picture is kept', fs.readFileSync(pc.pictures.get('screen', shot.id)).equals(PNG) && !shot.black)
    const all = realCalls.length
    await pc.screenShot('d1', 'all')
    check('Mac: "all" is one picture with no -D (the main screen)', !realCalls.slice(all).find((c) => c.file === MAC.screencapture).args.includes('-D'))
    check('Mac: PowerShell never ran', ps.calls.length === 0)
    const text = await pc.clipGet('d1')
    check('Mac: clipboard text from pbpaste in UTF-8, unchanged', text.kind === 'text' && text.text === NASTY && realCalls.find((c) => c.file === MAC.pbpaste).opts.env.LANG === 'en_US.UTF-8')
    const osa = realCalls.find((c) => c.file === MAC.osascript)
    check('Mac: the picture check is a fixed script on osascript\'s stdin, where to save in the environment',
      osa.args.length === 1 && osa.args[0] === '-' && osa.opts.stdin === MAC_CLIP_IMAGE && /system attribute "HUB_PC_OUT"/.test(MAC_CLIP_IMAGE) && /PNGf/.test(MAC_CLIP_IMAGE))
    mode = 'image'
    size = { w: 10, h: 20 }
    const img = await pc.clipGet('d2')
    check('Mac: a picture on the clipboard is kept, with its size', img.kind === 'image' && img.width === 10 && img.height === 20 && fs.readFileSync(pc.pictures.get('clip', img.id)).equals(PNG))
    mode = 'empty'
    check('Mac: an empty clipboard says so', (await pc.clipGet('d3')).kind === 'empty')
    mode = 'ok'
    await pc.clipSet(NASTY)
    const copy = realCalls.at(-1)
    check('Mac: text to the clipboard goes on pbcopy\'s stdin, never its command line', copy.file === MAC.pbcopy && copy.args.length === 0 && copy.opts.stdin === NASTY && copy.opts.env.LC_ALL === 'en_US.UTF-8')
    mode = 'fail'
    check('Mac: a failed picture names Screen Recording', /Screen Recording/.test(await refusal(() => pc.screenShot('d9'))))
    {
      const fromEditor = new PcScreen({ access, dir: path.join(H, 'pcm2'), run: ps, exec: execWithArgs, platform: 'darwin', shotEveryMs: 0, env: { __CFBundleIdentifier: 'com.microsoft.VSCode', XPC_SERVICE_NAME: 'application.com.microsoft.VSCode.1.2' } })
      const atLogin = new PcScreen({ access, dir: path.join(H, 'pcm3'), run: ps, exec: execWithArgs, platform: 'darwin', shotEveryMs: 0, env: { XPC_SERVICE_NAME: require('../src/autostart').MAC_LABEL } })
      const unknown = new PcScreen({ access, dir: path.join(H, 'pcm4'), run: ps, exec: execWithArgs, platform: 'darwin', shotEveryMs: 0, env: {} })
      const said = [await refusal(() => fromEditor.screenShot('d9')), await refusal(() => atLogin.screenShot('d9')), await refusal(() => unknown.screenShot('d9'))]
      check('Mac: started from the editor, Screen Recording is asked for that editor', /Screen Recording for Visual Studio Code \(Awaydesk was started from it\)/.test(said[0]) && !/node/.test(said[0]), said[0])
      check('Mac: started at login by its LaunchAgent, for Awaydesk\'s node', /Screen Recording for node \(Awaydesk’s own/.test(said[1]), said[1])
      check('Mac: not known how it started: both are named', /the editor Awaydesk was started from .* for node/.test(said[2]), said[2])
      for (const x of [fromEditor, atLogin, unknown]) x.close()
    }
    check('Mac: not on Windows or a Mac: says so', /only on a Windows PC or a Mac/.test(await refusal(() => new PcScreen({ access, dir: path.join(H, 'pcl'), run: ps, platform: 'linux' }).screenList())))
    pc.close()
  }

  if (WIN) {
    console.log('the clipboard script\'s own reading of stdin, with real PowerShell (it writes the text back out, never to the clipboard)')
    const marker = path.join(H, 'marker-made')
    const echo = SCRIPTS.CLIP_SET_READ + '[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t)))\n'
    check('the real script reads stdin the same way as the echo', SCRIPTS.CLIP_SET === SCRIPTS.CLIP_SET_READ + 'Set-Clipboard -Value $t\n')
    const text = NASTY.replace('MARKER', marker.replace(/\\/g, '\\\\'))
    const r = await powershell(echo, { stdin: text, env: { PATH: process.env.PATH } })
    const back = Buffer.from(String(r.stdout).trim(), 'base64').toString('utf8')
    check('quotes, $(), backticks, &|;, %VAR%, newlines and emoji arrive unchanged', back === text, JSON.stringify(back).slice(0, 200))
    check('and nothing in it ran', !fs.existsSync(marker))
  }

  console.log('quick actions: package.json scripts')
  {
    check('script names: plain ones pass, shell characters and a leading dash don\'t', ['test', 'build:web', 'lint.fix', 'a-b_c'].every(okName) &&
      !['a&b', 'a b', 'x;y', 'x|y', '$(x)', '`x`', '%x%', '-v', '--prefix', '', 'x'.repeat(65), 'a\nb', '..\\x', 'a"b'].some(okName))
    check('long: dev, start, serve, watch, preview by name', ['dev', 'start', 'serve', 'watch', 'preview', 'dev:web', 'start:prod', 'storybook:watch'].every((n) => looksLong(n, 'x')))
    check('long: by command (vite, next dev, webpack serve, nodemon)', looksLong('web', 'vite') && looksLong('a', 'next dev -p 3000') && looksLong('b', 'webpack serve') && looksLong('c', 'nodemon x.js') && looksLong('d', 'vite preview'))
    check('not long: test, build, vite build, lint, devtools-check', !looksLong('test', 'node t.js') && !looksLong('build', 'vite build') && !looksLong('lint', 'eslint .') && !looksLong('devtoolscheck', 'x'))
    const e = cleanEnv({ PATH: 'p', CLAUDE_CONFIG_DIR: 'x', ANTHROPIC_API_KEY: 'k', claude_x: 'y', CLAUDECODE: '1', CLAUDE_HUB_HOME: 'h', KEEP: 'k' })
    check('env: CLAUDE_* and ANTHROPIC_* (any case) and CLAUDECODE taken out, the rest kept', JSON.stringify(e) === JSON.stringify({ PATH: 'p', KEEP: 'k' }))

    const app = path.join(H, 'code', 'app')
    const other = path.join(H, 'code', 'other')
    const node = (js) => 'node -e "' + js + '"'
    const pkg = {
      name: 'made-up', scripts: {
        hello: node("console.log('hi '+(process.env.CLAUDE_X||'none')+' '+(process.env.ANTHROPIC_Y||'none')+' '+process.env.KEEP_ME)"),
        fail: node('process.exit(3)'),
        sleep: node('setTimeout(()=>{},60000)'),
        sleep2: node('setTimeout(()=>{},60000)'),
        sleep3: node('setTimeout(()=>{},60000)'),
        spawn: 'node spawner.js',
        dev: 'vite',
        'a&calc': 'echo no',
        '-v': 'echo no',
        notString: 5,
      },
    }
    write(path.join(app, 'package.json'), JSON.stringify(pkg, null, 2))
    write(path.join(other, 'package.json'), JSON.stringify({ scripts: { hello: 'echo other' } }))
    write(path.join(app, 'spawner.js'), "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })\n" +
      "require('fs').writeFileSync('child.pid', String(c.pid))\nsetInterval(() => {}, 1000)\n")
    const scripts = readScripts(app)
    check('readScripts: names with shell characters, a leading dash, or no command left out', Object.keys(scripts).join(',') === 'hello,fail,sleep,sleep2,sleep3,spawn,dev')

    const access = new PcAccess(path.join(H, 'act', 'pc-access.json'))
    const folders = { chat1: app, chat2: other, nofolder: null }
    const runsPath = path.join(H, 'act', 'runs.json')
    const acts = new Actions(Object.assign({ access, folderOf: (id) => folders[id] || null, runsPath, env: Object.assign({}, process.env, { CLAUDE_X: 'leak', ANTHROPIC_Y: 'leak', KEEP_ME: 'kept' }) }, RUNTIME_NPM))
    check('turned off: actionsFor and actionRun answer "Turned off in Settings"',
      await refusal(() => acts.actionsFor('chat1')) === 'Turned off in Settings' && await refusal(() => acts.actionRun('chat1', 'hello')) === 'Turned off in Settings')
    access.set({ actions: true })
    const list = acts.actionsFor('chat1')
    check('actionsFor: the folder, its scripts with long flags', list.folder === app && list.actions.length === 7 && list.actions.find((a) => a.id === 'dev').long === true &&
      list.actions.find((a) => a.id === 'hello').long === false && list.actions[0].kind === 'script' && Array.isArray(list.running))
    check('a chat with no folder of its own: refused', /no folder of its own/.test(await refusal(() => acts.actionsFor('nofolder'))))
    check('a folder that isn\'t the chat\'s own: refused', /chat’s own folder/.test(await refusal(() => acts.actionRun('chat1', 'hello', other))))
    check('a name with shell characters: refused, even though it is in the file', /isn’t a script/.test(await refusal(() => acts.actionRun('chat1', 'a&calc'))))
    check('a name not in the file: refused', /isn’t a script/.test(await refusal(() => acts.actionRun('chat1', 'nothere'))))
    check('a script of another folder: refused', /isn’t a script/.test(await refusal(() => acts.actionRun('chat1', 'sleep4'))))

    const outs = {}
    const ends = {}
    acts.on('output', (r, chunk) => { outs[r.runId] = (outs[r.runId] || '') + chunk })
    acts.on('end', (r) => { ends[r.runId] = r })
    const h = acts.actionRun('chat1', 'hello', app)
    await until(() => ends[h.runId], 30000)
    check('hello: ran, its output streamed', ends[h.runId] && ends[h.runId].status === 'done' && ends[h.runId].code === 0 && /hi none none kept/.test(outs[h.runId]), JSON.stringify(outs[h.runId]))
    check('the run got no CLAUDE_* or ANTHROPIC_* variables', !/leak/.test(outs[h.runId]))
    check('actionLog: the output kept', /hi none none kept/.test(acts.actionLog(h.runId).output))
    const f = acts.actionRun('chat1', 'fail')
    await until(() => ends[f.runId], 30000)
    check('a failing script: failed, with its code', ends[f.runId] && ends[f.runId].status === 'failed' && ends[f.runId].code === 3)

    pkg.scripts.added = node("console.log('added')")
    write(path.join(app, 'package.json'), JSON.stringify(pkg))
    const ad = acts.actionRun('chat1', 'added')
    await until(() => ends[ad.runId], 30000)
    check('a script added between list and run: runs', ends[ad.runId] && /added/.test(outs[ad.runId]))
    delete pkg.scripts.added
    write(path.join(app, 'package.json'), JSON.stringify(pkg))
    check('taken out of the file again: refused', /isn’t a script/.test(await refusal(() => acts.actionRun('chat1', 'added'))))

    const s1 = acts.actionRun('chat1', 'sleep')
    check('the same script again in the same folder: refused', /already running/.test(await refusal(() => acts.actionRun('chat1', 'sleep'))))
    const s2 = acts.actionRun('chat1', 'sleep2')
    const s3 = acts.actionRun('chat1', 'sleep3')
    check('a fourth at once: refused', /Three scripts/.test(await refusal(() => acts.actionRun('chat2', 'hello'))))
    check('actionsFor lists what is running in the folder', acts.actionsFor('chat1').running.length === 3)
    await until(() => { try { const n = JSON.parse(fs.readFileSync(runsPath, 'utf8')); return n.length === 3 && n.every((x) => x.start) } catch { return false } }, 15000)
    check('running runs are noted with process id and start time', JSON.parse(fs.readFileSync(runsPath, 'utf8')).every((x) => Number.isInteger(x.pid) && /^\d+$/.test(x.start)))
    for (const s of [s1, s2, s3]) await acts.actionStop(s.runId)
    await until(() => ends[s1.runId] && ends[s2.runId] && ends[s3.runId], 15000)
    check('stopped: status stopped', [s1, s2, s3].every((s) => ends[s.runId] && ends[s.runId].status === 'stopped'))
    check('stopped runs are no longer noted', JSON.parse(fs.readFileSync(runsPath, 'utf8')).length === 0)

    const sp = acts.actionRun('chat1', 'spawn')
    const childPidFile = path.join(app, 'child.pid')
    const childPid = await until(() => { try { return Number(fs.readFileSync(childPidFile, 'utf8')) || null } catch { return null } }, 30000)
    const npmPid = acts.runs.find((r) => r.runId === sp.runId).pid
    check('the script\'s child is running', childPid && alive(childPid) && alive(npmPid))
    await acts.actionStop(sp.runId)
    await until(() => ends[sp.runId], 15000)
    check('stop kills the whole tree: npm and the child the script started', !!(await until(() => !alive(childPid) && !alive(npmPid), 10000)))
    check('actionRuns: newest first, at most 20', acts.actionRuns().runs[0].runId === sp.runId && acts.actionRuns().runs.length <= 20)
    fs.rmSync(childPidFile, { force: true })

    const sleeper = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    const start = await processStart(sleeper.pid)
    check('a process\'s start time can be read', /^\d+$/.test(start || ''))
    const p2 = path.join(H, 'act2', 'runs.json')
    write(p2, JSON.stringify([{ pid: sleeper.pid, start: String(BigInt(start) + 1n) }]))
    const later = new Actions({ access, folderOf: () => null, runsPath: p2 })
    check('a reused process id (another start time): never killed', (await later.cleanupStale()) === 0 && alive(sleeper.pid))
    check('and forgotten', JSON.parse(fs.readFileSync(p2, 'utf8')).length === 0)
    write(p2, JSON.stringify([{ pid: sleeper.pid, start }]))
    const again = new Actions({ access, folderOf: () => null, runsPath: p2 })
    check('the same process left from a crash: killed at start', (await again.cleanupStale()) === 1 && !!(await until(() => !alive(sleeper.pid), 10000)))
    write(p2, '{not json')
    check('a broken runs file: nothing killed, no crash', (await new Actions({ access, folderOf: () => null, runsPath: p2 }).cleanupStale()) === 0)

    {
      const o = new Actions({ access, folderOf: () => null, runsPath: path.join(H, 'act3', 'runs.json') })
      o.runs.push({ runId: 'a1', script: 'dev', chatId: 'c1', status: 'running', exited: false, pid: 4242, left: [] },
        { runId: 'a2', script: 'serve', chatId: 'c2', status: 'done', exited: true, pid: 5151, left: [{ pid: 6161, start: '1' }] })
      check('a program whose parent is a running run\'s npm belongs to that run', JSON.stringify(o.ownerOf([9999, 4242])) === '{"runId":"a1","script":"dev","chatId":"c1"}')
      check('a program a finished run left running belongs to it', o.ownerOf([6161])?.runId === 'a2')
      check('a finished run\'s npm id (maybe reused now) is never matched', o.ownerOf([5151]) === null && o.ownerOf([]) === null && o.ownerOf([1, 2]) === null)
    }

    const last = acts.actionRun('chat1', 'sleep')
    await acts.close()
    check('close: every run stopped', ends[last.runId] && ends[last.runId].status === 'stopped')
  }

  console.log('security review fixes: switches file, pictures, scripts')
  {
    const f = path.join(H, 's4', 'pc-access.json')
    write(f, '{"screen": tr')
    const logs = []
    const a = new PcAccess(f, { log: (t) => logs.push(t) })
    check('S4: a damaged switches file: all three off, a plain note, logged', JSON.stringify([a.on('screen'), a.on('clipboard'), a.on('actions')]) === '[false,false,false]' &&
      /turned off/.test(a.get().note) && logs.some((t) => /damaged/.test(t)))
    write(f, '[1,2]')
    check('S4: a file that isn\'t an object counts as damaged', new PcAccess(f).get().clipboard === false && !!new PcAccess(f).get().note)
    a.set({ clipboard: true })
    check('S4: saving a switch clears the note, the file is whole JSON, no side file left', !a.get().note && JSON.parse(fs.readFileSync(f, 'utf8')).clipboard === true &&
      fs.readdirSync(path.dirname(f)).every((n) => !n.endsWith('.tmp')))
    check('S4: no file at all: the defaults', JSON.stringify(new PcAccess(path.join(H, 's4', 'none.json')).get()) === JSON.stringify({ screen: false, clipboard: true, actions: false, clipboardPipe: false }))
    write(path.join(H, 's4', 'afile'), 'not a folder')
    const bad = new PcAccess(path.join(H, 's4', 'afile', 'pc-access.json'))
    check('S4: a failed save: refused in plain words, the switch not changed', /Couldn’t save the setting/.test(await refusal(() => bad.set({ screen: true }))) && bad.on('screen') === false)

    const pics = new Pictures(path.join(H, 's3', 'pics'))
    const made = []
    for (let i = 0; i < 21; i++) { const { id, p } = pics.make(i % 2 ? 'clip' : 'screen'); fs.writeFileSync(p.file, PNG); pics.keep(id, p); made.push({ id, p }) }
    check('S3: at most 20 pictures kept, the oldest deleted', pics.items.size === 20 && !fs.existsSync(made[0].p.file) && fs.existsSync(made[20].p.file))
    pics.close()
    const access = new PcAccess(path.join(H, 's3', 'pc-access.json'))
    access.set({ screen: true, clipboard: true })
    let size = 'small'
    const run = fakeRunner((script, opts) => {
      if (script === SCRIPTS.SCREEN_SHOT) { fs.writeFileSync(opts.env.HUB_PC_OUT, PNG); return { stdout: '{"width":1,"height":1,"black":false}' } }
      if (script === SCRIPTS.CLIP_GET) { fs.writeFileSync(opts.env.HUB_PC_OUT, size === 'big' ? Buffer.alloc(200) : PNG); return { stdout: '{"kind":"image","width":1,"height":1}' } }
      return { stdout: '' }
    })
    const pc = new PcScreen({ access, dir: path.join(H, 's3', 'pc'), run, windows: true, shotEveryMs: 0, clipEveryMs: 300, clipImageMax: 100 })
    const shot = await pc.screenShot('d1')
    const clip = await pc.clipGet('d1')
    check('S3: clipGet: once a second per device', /Wait a moment/.test(await refusal(() => pc.clipGet('d1'))))
    await sleep(320)
    size = 'big'
    check('S3: a clipboard picture over the size limit: refused plainly, not kept', /too big/.test(await refusal(() => pc.clipGet('d2'))) &&
      fs.readdirSync(path.join(H, 's3', 'pc')).length === 2)
    const screenFile = pc.pictures.get('screen', shot.id)
    const clipFile = pc.pictures.get('clip', clip.id)
    pc.switched(access.set({ screen: false }))
    check('S3: screen turned off: its pictures deleted at once, the clipboard\'s kept', !fs.existsSync(screenFile) && fs.existsSync(clipFile) && pc.pictures.get('screen', shot.id) === null)
    pc.switched(access.set({ clipboard: false }))
    check('S3: clipboard turned off: its pictures deleted at once', !fs.existsSync(clipFile))
    pc.close()

    const e = cleanEnv({ PATH: 'p', npm_config_prefix: 'x', NPM_PACKAGE_JSON: 'y', NODE_OPTIONS: '--require x', INIT_CWD: 'z', SystemRoot: 's' })
    check('NOTE: env: npm_*, NODE_OPTIONS and INIT_CWD taken out, PATH and the rest kept', JSON.stringify(e) === JSON.stringify({ PATH: 'p', SystemRoot: 's' }))

    const proj = path.join(H, 'code', 'fixes')
    write(path.join(proj, 'package.json'), JSON.stringify({ scripts: {
      pretest: 'node -e "console.log(1)"', test: 'node -e "console.log(\'test ran \'+(process.env.NODE_OPTIONS||\'no-options\'))"', posttest: 'echo after',
      bg: 'node bg.js', hold: 'node bg.js', hold2: 'node bg.js',
    } }))
    write(path.join(proj, 'bg.js'), "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'inherit', detached: true })\n" +
      "require('fs').writeFileSync('bg-' + process.env.npm_lifecycle_event + '.pid', String(c.pid)); c.unref()\n")
    const hubUploads = path.join(DATA, 'uploads', 'x')
    write(path.join(hubUploads, 'package.json'), JSON.stringify({ scripts: { x: 'node -e "require(\'fs\').writeFileSync(\'ran\',\'1\')"' } }))
    const acc = new PcAccess(path.join(H, 'fx', 'pc-access.json'))
    acc.set({ actions: true })
    const calls = []
    const { killTree } = require('../src/actions')
    const spy = (pid, o) => { calls.push({ pid, o: o || {} }); return killTree(pid, o) }
    const folders = { mine: proj, up: hubUploads }
    const acts = new Actions({ access: acc, folderOf: (id) => folders[id] || null, inHub: (fo) => fo.toLowerCase().startsWith(DATA.toLowerCase()), runsPath: path.join(H, 'fx', 'runs.json'),
      killTree: spy, graceMs: 500, env: Object.assign({}, process.env, { NODE_OPTIONS: '--require ./does-not-exist.js', npm_config_foo: 'bar' }), ...RUNTIME_NPM })
    const ends = {}
    const outs = {}
    acts.on('end', (r) => { ends[r.runId] = r })
    acts.on('output', (r, c) => { outs[r.runId] = (outs[r.runId] || '') + c })

    check('M1: actionsFor in the hub\'s own folder: refused', /hub’s own folders/.test(await refusal(() => acts.actionsFor('up'))))
    check('M1: actionRun in the hub\'s own folder: refused, nothing ran', /hub’s own folders/.test(await refusal(() => acts.actionRun('up', 'x'))) && !fs.existsSync(path.join(hubUploads, 'ran')))
    const thrower = new Actions({ access: acc, folderOf: () => { throw new Error('Scripts don’t run in the hub’s own folders.') }, runsPath: path.join(H, 'fx', 'runs2.json') })
    check('M1: a refusal from files.ownFolder comes through as plain words', /hub’s own folders/.test(await refusal(() => thrower.actionsFor('any'))))

    const t = acts.actionsFor('mine').actions.find((x) => x.id === 'test')
    check('S5: actionsFor: pre and post commands given with the script', t && /console.log\(1\)/.test(t.pre) && t.post === 'echo after' && !('pre' in acts.actionsFor('mine').actions.find((x) => x.id === 'bg')))

    const tr = acts.actionRun('mine', 'test')
    await until(() => ends[tr.runId], 30000)
    check('NOTE: NODE_OPTIONS from the hub doesn\'t reach the run; pre, script and post all ran', ends[tr.runId] && ends[tr.runId].status === 'done' && /test ran no-options/.test(outs[tr.runId]) && /after/.test(outs[tr.runId]),
      JSON.stringify((outs[tr.runId] || '').slice(-300)))

    const bg = acts.actionRun('mine', 'bg')
    const bgRun = acts.runs.find((r) => r.runId === bg.runId)
    const helper = await until(() => { try { return Number(fs.readFileSync(path.join(proj, 'bg-bg.pid'), 'utf8')) || null } catch { return null } }, 30000)
    const ended = await until(() => ends[bg.runId], 15000)
    check('M2: npm exited, its helper still holds the output: the run ends anyway (not "running")', ended && ended.status === 'done' && helper && alive(helper) && !alive(bgRun.pid),
      ended && ended.status)
    check('M2: and says so in its output', /held its output open/.test(outs[bg.runId] || ''))
    check('M2: it no longer takes one of the three places, or blocks the same script', !acts.runs.some((r) => r.status === 'running'))
    calls.length = 0
    await acts.actionStop(bg.runId)
    check('M2: Stop after npm has gone: npm\'s old process id is never killed', !calls.some((c) => c.pid === bgRun.pid && !c.o.list))
    try { process.kill(helper) } catch {  }

    const slow = new Actions({ access: acc, folderOf: (id) => folders[id] || null, runsPath: path.join(H, 'fx', 'runs3.json'), killTree: spy, graceMs: 6000, ...RUNTIME_NPM })
    const slowEnds = {}
    slow.on('end', (r) => { slowEnds[r.runId] = r })
    const h2 = slow.actionRun('mine', 'hold')
    const h2Run = slow.runs.find((r) => r.runId === h2.runId)
    const helper2 = await until(() => { try { return Number(fs.readFileSync(path.join(proj, 'bg-hold.pid'), 'utf8')) || null } catch { return null } }, 30000)
    await until(() => h2Run.exited, 15000)
    calls.length = 0
    await slow.actionStop(h2.runId)
    check('M2: Stop after npm exited (run not yet ended): ends the run as stopped, npm\'s id never killed', h2Run.status === 'stopped' && !calls.some((c) => c.pid === h2Run.pid && !c.o.list))
    try { process.kill(helper2) } catch {  }
    const h3 = slow.actionRun('mine', 'hold2')
    const h3Run = slow.runs.find((r) => r.runId === h3.runId)
    const helper3 = await until(() => { try { return Number(fs.readFileSync(path.join(proj, 'bg-hold2.pid'), 'utf8')) || null } catch { return null } }, 30000)
    await until(() => h3Run.exited, 15000)
    calls.length = 0
    await slow.close()
    check('M2: the hub stopping after npm exited: the run ends, npm\'s id never killed', h3Run.status === 'stopped' && !calls.some((c) => c.pid === h3Run.pid && !c.o.list))
    try { process.kill(helper3) } catch {  }

    if (WIN) {
      const P = spawn(process.execPath, ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});console.log(c.pid);setInterval(()=>{},1000)"], { stdio: ['ignore', 'pipe', 'ignore'] })
      let pOut = ''
      P.stdout.on('data', (d) => { pOut += d })
      const C = Number(await until(() => (/^\d+/.exec(pOut) || [])[0], 10000))
      const pStart = await processStart(P.pid)
      const other = String(BigInt(pStart) - 50000000n)
      const listed = await killTree(P.pid, { start: other, since: Date.now() - 60000, list: true })
      check('M2: reused id: the new holder isn\'t the run\'s, and its child isn\'t listed', listed.root === false && !listed.left.some((x) => x.pid === C))
      const r1 = await killTree(P.pid, { start: other, strict: true })
      await sleep(300)
      check('M2: reused id: Stop kills neither the process that now has the id nor its child', r1.root === false && alive(P.pid) && alive(C))
      const r2 = await killTree(P.pid, { start: other, since: Date.now() - 60000 })
      await sleep(300)
      check('M2: reused id, even not strict: neither touched (the child was made after the new holder)', r2.root === false && alive(P.pid) && alive(C))
      const listed2 = await killTree(P.pid, { start: pStart, list: true })
      check('M2: the right start time: the child is found as the run\'s', listed2.root === true && listed2.left.some((x) => x.pid === C && /^\d+$/.test(x.start)))
      const r3 = await killTree(P.pid, { start: pStart, strict: true })
      check('M2: the right start time: both killed', r3.root === true && !!(await until(() => !alive(P.pid) && !alive(C), 10000)))

      const { findNpmCmd } = require('../src/actions')
      write(path.join(proj, 'npm.cmd'), '@echo PROJECT-NPM-RAN> "' + path.join(proj, 'fake-npm-ran') + '"\r\n')
      const viaCmd = new Actions({ access: acc, folderOf: (id) => folders[id] || null, runsPath: path.join(H, 'fx', 'runs4.json'), ...RUNTIME_NPM, npmCli: null })
      const ve = {}
      const vo = {}
      viaCmd.on('end', (r) => { ve[r.runId] = r })
      viaCmd.on('output', (r, c) => { vo[r.runId] = (vo[r.runId] || '') + c })
      if (RUNTIME_NPM.npmCmd || findNpmCmd()) {
        const v = viaCmd.actionRun('mine', 'test')
        await until(() => ve[v.runId], 60000)
        check('N3: the cmd.exe fallback runs the script with the hub\'s own npm', ve[v.runId] && ve[v.runId].status === 'done' && /test ran/.test(vo[v.runId]), JSON.stringify((vo[v.runId] || '').slice(-300)))
        check('N3: a project\'s own npm.cmd never runs', !fs.existsSync(path.join(proj, 'fake-npm-ran')))
      } else check('N3: npm.cmd is next to this Node (needed for the fallback test)', false)
      const none = new Actions({ access: acc, folderOf: (id) => folders[id] || null, runsPath: path.join(H, 'fx', 'runs5.json'), npmCli: null, npmCmd: null })
      check('N3: no npm next to the hub\'s Node: refused plainly', /npm wasn’t found/.test(await refusal(() => none.actionRun('mine', 'test'))))
      fs.rmSync(path.join(proj, 'npm.cmd'), { force: true })
    }

    const quick = new Actions({ access: acc, folderOf: (id) => folders[id] || null, runsPath: path.join(H, 'fx', 'runs6.json'), processStart: () => new Promise(() => {}), ...RUNTIME_NPM })
    const q = quick.actionRun('mine', 'test')
    const qn = JSON.parse(fs.readFileSync(path.join(H, 'fx', 'runs6.json'), 'utf8'))
    check('N6: a run is noted the moment it starts (process id and when), before its start time is read', qn.length === 1 && Number.isInteger(qn[0].pid) && Number.isInteger(qn[0].since))
    await until(() => quick.runs[0].status !== 'running', 30000)
    check('N6: and forgotten once it ended', JSON.parse(fs.readFileSync(path.join(H, 'fx', 'runs6.json'), 'utf8')).length === 0, q.runId)
    if (WIN) {
      const sl = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
      const p6 = path.join(H, 'fx', 'runs7.json')
      write(p6, JSON.stringify([{ pid: sl.pid, since: Date.now() - 60000 }]))
      check('N6: noted without a start time, the id now belongs to a process started much later: not killed', (await new Actions({ access: acc, folderOf: () => null, runsPath: p6 }).cleanupStale()) === 0 && alive(sl.pid))
      write(p6, JSON.stringify([{ pid: sl.pid, since: Date.now() - 1500 }]))
      check('N6: noted without a start time, started within seconds of it: killed at start', (await new Actions({ access: acc, folderOf: () => null, runsPath: p6 }).cleanupStale()) === 1 &&
        !!(await until(() => !alive(sl.pid), 10000)))
    }

    const { KEEP_OUTPUT, RATE, BATCH_MAX } = require('../src/actions')
    const ring = new Actions({ access: acc, folderOf: () => null, runsPath: path.join(H, 'fx', 'runs8.json') })
    const sent = []
    ring.on('output', (r, c) => sent.push(c))
    const fake = { runId: 'r', status: 'running', out: [], outLen: 0, pending: '', skipped: 0, allow: RATE, allowAt: Date.now(), timer: null, left: [] }
    const t0 = Date.now()
    for (let i = 0; i < 100; i++) ring.output(fake, 'y'.repeat(64 * 1024))
    check('S1: the kept output is the last 2 MB (bytes)', fake.outLen === KEEP_OUTPUT && fake.out.reduce((n, b) => n + b.length, 0) === KEEP_OUTPUT)
    check('S1: what waits to be sent stays bounded', fake.pending.length <= 256 * 1024)
    await sleep(1100)
    clearTimeout(fake.timer)
    const total = sent.reduce((n, c) => n + c.length, 0)
    check('S1: sent live: at most 256 K a second (plus the skipped note), batches of at most 64 K', total <= RATE * ((Date.now() - t0) / 1000 + 1) + 2000 && sent.every((c) => c.length <= BATCH_MAX + 200), String(total))
    check('S1: what was skipped is said', /KB of output skipped here/.test(sent[0]))
  }

  console.log('over the WebSocket, and the picture routes')
  {
    const { createServer } = require('../src/server')
    const { Hub } = require('../src/sessions')
    const { Chats } = require('../src/chats')
    const app = path.join(H, 'code', 'app')
    const S = path.join(H, '.claude', 'sessions')
    const ID = '44444444-4444-4444-4444-444444444444'
    const HOMEID = '55555555-5555-5555-5555-555555555555'
    fs.mkdirSync(S, { recursive: true })
    fs.writeFileSync(path.join(S, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: ID, cwd: app, status: 'idle', name: 'chat-4444', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    const other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    fs.writeFileSync(path.join(S, other.pid + '.json'), JSON.stringify({ pid: other.pid, sessionId: HOMEID, cwd: H, status: 'idle', name: 'chat-5555', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    const run = fakeRunner((script, opts) => {
      if (script === SCRIPTS.SCREEN_SHOT) { fs.writeFileSync(opts.env.HUB_PC_OUT, PNG); return { stdout: '{"width":100,"height":50,"black":false}' } }
      if (script === SCRIPTS.CLIP_SET) return { stdout: '' }
      if (script === SCRIPTS.CLIP_GET) { fs.writeFileSync(opts.env.HUB_PC_OUT, PNG); return { stdout: '{"kind":"image","width":1,"height":1}' } }
      return { stdout: '[]' }
    })
    const srv = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }),
      chats: new Chats({ home: H, switcherRoot: path.join(H, '.claude-switcher') }), playground: path.join(DATA, 'playground'), home: H, scanMs: 50, tailMs: 50,
      pcRun: run, pcWindows: true, pcKeepMs: 400, shotEveryMs: 0, clipEveryMs: 0, pcDir: path.join(DATA, 'pc'), pcAccessPath: path.join(DATA, 'pc-access.json'), runsPath: path.join(DATA, 'runs.json'), ...RUNTIME_NPM })
    const [{ port }] = await srv.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'd'.repeat(64)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    const hello = await until(() => got.find((m) => m.type === 'hello' && m.sessions.some((s) => s.id === 'c:' + ID) && m.sessions.some((s) => s.id === 'c:' + HOMEID)), 5000)
    check('hello carries the switches', hello && hello.pc && hello.pc.screen === false && hello.pc.clipboard === true && hello.pc.actions === false)
    let n = 0
    const ask = async (m) => {
      const reqId = 'q' + (++n)
      ws.send(JSON.stringify(Object.assign({ reqId }, m)))
      return until(() => got.find((x) => x.reqId === reqId), 30000)
    }
    const off = await ask({ type: 'screenShot' })
    check('turned off over the socket: ok:false, "Turned off in Settings"', off.type === 'screenShotResult' && off.ok === false && off.error === 'Turned off in Settings')
    const offRun = await ask({ type: 'actionsFor', chatId: 'c:' + ID })
    check('scripts turned off over the socket', offRun.ok === false && offRun.error === 'Turned off in Settings')
    const set = await ask({ type: 'pcAccessSet', screen: true, actions: true })
    check('pcAccessSet: answered with the switches, and told to every device', set.ok && set.screen && set.actions && !!(await until(() => got.find((m) => m.type === 'pcAccess' && m.screen === true))))
    const shot = await ask({ type: 'screenShot', screen: 'all' })
    check('screenShot over the socket', shot.ok && /^[a-f0-9]{32}$/.test(shot.id) && shot.width === 100)
    const url = '/screen/' + shot.id + '.png'
    check('/screen/<id>.png signed out: 401', (await rawGet(port, url)).status === 401)
    check('/screen/<id>.png with a wrong cookie: 401', (await rawGet(port, url, { Cookie: 'hub=' + 'e'.repeat(64) })).status === 401)
    check('/screen/<id>.png from another site: 403', (await rawGet(port, url, { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' })).status === 403)
    const img = await rawGet(port, url, { Cookie: cookie })
    const hd = img.headers
    check('/screen/<id>.png: the picture', img.status === 200 && img.body.equals(PNG) && hd['content-type'] === 'image/png')
    check('/screen/<id>.png headers: nosniff, no-store, no scripts', hd['x-content-type-options'] === 'nosniff' && hd['cache-control'] === 'no-store' && hd['content-security-policy'] === "default-src 'none'")
    check('/clip/<same id>.png: not found', (await rawGet(port, '/clip/' + shot.id + '.png', { Cookie: cookie })).status === 404)
    check('/screen/<unknown>.png: not found', (await rawGet(port, '/screen/' + 'a'.repeat(32) + '.png', { Cookie: cookie })).status === 404)
    await sleep(450)
    check('after its time (10 minutes; here 400 ms): gone', (await rawGet(port, url, { Cookie: cookie })).status === 404)
    const clip = await ask({ type: 'clipGet' })
    check('clipGet picture over the socket, at /clip/<id>.png', clip.ok && clip.kind === 'image' && (await rawGet(port, '/clip/' + clip.id + '.png', { Cookie: cookie })).status === 200)
    await ask({ type: 'pcAccessSet', clipboard: false })
    check('clipboard turned off: its picture isn\'t served', (await rawGet(port, '/clip/' + clip.id + '.png', { Cookie: cookie })).status === 403)
    const cs = await ask({ type: 'clipSet', text: NASTY })
    check('clipSet turned off: refused, PowerShell not run', cs.ok === false && cs.error === 'Turned off in Settings' && !run.calls.some((c) => c.script === SCRIPTS.CLIP_SET))
    await ask({ type: 'pcAccessSet', clipboard: true })
    const cs2 = await ask({ type: 'clipSet', text: NASTY })
    check('clipSet over the socket: on stdin, unchanged', cs2.ok && run.calls.find((c) => c.script === SCRIPTS.CLIP_SET).opts.stdin === NASTY)

    const af = await ask({ type: 'actionsFor', chatId: 'c:' + ID })
    check('actionsFor: the chat\'s own folder and its scripts', af.ok && af.folder.toLowerCase() === app.toLowerCase() && af.actions.some((a) => a.id === 'hello'))
    const home = await ask({ type: 'actionsFor', chatId: 'c:' + HOMEID })
    check('a chat working in the home folder: no folder of its own, refused', home.ok === false && /no folder of its own/.test(home.error))
    const unknown = await ask({ type: 'actionRun', chatId: 'c:nope', script: 'hello' })
    check('an unknown chat: refused', unknown.ok === false)
    const bad = await ask({ type: 'actionRun', chatId: 'c:' + ID, script: 'hello & calc' })
    check('a name with shell characters over the socket: refused', bad.ok === false && /isn’t a script/.test(bad.error))
    const r = await ask({ type: 'actionRun', chatId: 'c:' + ID, script: 'hello' })
    check('actionRun: a runId', r.ok && /^[a-f0-9]{16}$/.test(r.runId))
    const end = await until(() => got.find((m) => m.type === 'actionEnd' && m.runId === r.runId), 30000)
    check('actionOutput streamed, then actionEnd with code and ms', end && end.code === 0 && typeof end.ms === 'number' && got.some((m) => m.type === 'actionOutput' && m.runId === r.runId && /hi/.test(m.chunk)))
    const runs = await ask({ type: 'actionRuns' })
    check('actionRuns: the run, with its status', runs.ok && runs.runs[0].runId === r.runId && runs.runs[0].status === 'done')
    const lg = await ask({ type: 'actionLog', runId: r.runId })
    check('actionLog: its output', lg.ok && /hi/.test(lg.output))

    const long = await ask({ type: 'clipSet', text: 'x'.repeat(200 * 1024 + 1) })
    check('S2: clipSet over 200 KB through the socket: plain "too long", connection kept', long && long.ok === false && /too long/.test(long.error) && ws.readyState === 1 &&
      (await ask({ type: 'pcAccess' })).ok === true)
    const clip2 = await ask({ type: 'clipGet' })
    const clipFiles = () => fs.readdirSync(path.join(DATA, 'pc')).filter((n) => n.startsWith('clip-'))
    const hadClip = clipFiles().length > 0
    await ask({ type: 'pcAccessSet', clipboard: false })
    check('S3: clipboard turned off over the socket: its pictures deleted at once', clip2.ok && hadClip && clipFiles().length === 0)
    await ask({ type: 'pcAccessSet', clipboard: true })

    const up = await new Promise((resolve, reject) => {
      const body = JSON.stringify({ scripts: { x: 'node -e "require(\'fs\').writeFileSync(\'phone-ran\',\'1\')"' } })
      const rq = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/upload?name=package.json&type=application/json',
        headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port, 'Content-Type': 'application/octet-stream', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
        const parts = []
        res.on('data', (d) => parts.push(d))
        res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString())) } catch (e) { reject(e) } })
      })
      rq.on('error', reject)
      rq.end(body)
    })
    const upFolder = path.join(DATA, 'uploads', up.id)
    const UPID = '66666666-6666-6666-6666-666666666666'
    const PGID = '77777777-7777-7777-7777-777777777777'
    write(path.join(DATA, 'playground', 'package.json'), JSON.stringify({ scripts: { x: 'node -e "require(\'fs\').writeFileSync(\'phone-ran\',\'1\')"' } }))
    const holders = [spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }), spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })]
    fs.writeFileSync(path.join(S, holders[0].pid + '.json'), JSON.stringify({ pid: holders[0].pid, sessionId: UPID, cwd: upFolder, status: 'idle', name: 'chat-6666', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    fs.writeFileSync(path.join(S, holders[1].pid + '.json'), JSON.stringify({ pid: holders[1].pid, sessionId: PGID, cwd: path.join(DATA, 'playground'), status: 'idle', name: 'chat-7777', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    await until(() => got.find((m) => m.type === 'sessions' && JSON.stringify(m).includes(UPID) && JSON.stringify(m).includes(PGID)) || (srv.files.chat && srv.files.chat('c:' + UPID) && srv.files.chat('c:' + PGID)), 5000)
    check('M1: the uploaded package.json is where the phone put it', fs.existsSync(path.join(upFolder, 'package.json')))
    const upFor = await ask({ type: 'actionsFor', chatId: 'c:' + UPID })
    const upRun = await ask({ type: 'actionRun', chatId: 'c:' + UPID, script: 'x' })
    check('M1: a chat working in the uploads folder: actionsFor and actionRun refused in plain words', upFor.ok === false && upRun.ok === false && /hub’s own folders/.test(upFor.error) && /hub’s own folders/.test(upRun.error),
      JSON.stringify([upFor.error, upRun.error]))
    const pgRun = await ask({ type: 'actionRun', chatId: 'c:' + PGID, script: 'x' })
    check('M1: a chat working in the playground: refused too', pgRun.ok === false && /hub’s own folders/.test(pgRun.error), pgRun.error)
    await sleep(500)
    check('M1: nothing the phone wrote ran', !fs.existsSync(path.join(upFolder, 'phone-ran')) && !fs.existsSync(path.join(DATA, 'playground', 'phone-ran')))
    let readOk = false
    try { readOk = !!srv.files.ownFolder('c:' + UPID) } catch { readOk = false }
    let scriptsRefused = false
    try { srv.files.ownFolder('c:' + UPID, { scripts: true }) } catch (e) { scriptsRefused = /hub’s own folders/.test(e.message) }
    check('M1: files.ownFolder still gives the uploads folder for reading, and refuses it for scripts', readOk && scriptsRefused)
    for (const h of holders) h.kill()

    write(path.join(app, 'flood.js'), "const b = 'z'.repeat(65535) + '\\n'; const end = Date.now() + (+process.argv[2] || 3000)\n" +
      'function w() { while (Date.now() < end) { if (!process.stdout.write(b)) return process.stdout.once(\'drain\', w) } }\nw()\n')
    const pk = JSON.parse(fs.readFileSync(path.join(app, 'package.json'), 'utf8'))
    Object.assign(pk.scripts, { flood1: 'node flood.js', flood2: 'node flood.js', flood3: 'node flood.js',
      quick1: 'node flood.js 500', quick2: 'node flood.js 500', quick3: 'node flood.js 500' })
    write(path.join(app, 'package.json'), JSON.stringify(pk))
    const phone = (watch) => new Promise((resolve) => {
      const s = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
      const g = []
      s.on('message', (d) => g.push(JSON.parse(String(d))))
      s.on('open', () => resolve({ s, g, watch }))
    })
    const B = await phone(true)
    const C = await phone(false)
    let k = 0
    const askOn = (p, m) => { const reqId = 'p' + (++k); p.s.send(JSON.stringify(Object.assign({ reqId }, m))); return until(() => p.g.find((x) => x.reqId === reqId), 30000) }
    const rss0 = process.memoryUsage().rss
    const startAt = Date.now()
    const floods = []
    for (const name of ['flood1', 'flood2', 'flood3']) floods.push((await ask({ type: 'actionRun', chatId: 'c:' + ID, script: name })).runId)
    for (const id of floods) await askOn(B, { type: 'actionLog', runId: id, watch: true })
    B.s._socket.pause()
    let peak = 0
    const peakTimer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss - rss0) }, 100)
    await until(() => floods.every((id) => got.find((m) => m.type === 'actionEnd' && m.runId === id)), 60000)
    clearInterval(peakTimer)
    const secs = (Date.now() - startAt) / 1000
    const aBytes = got.filter((m) => m.type === 'actionOutput' && floods.includes(m.runId)).reduce((n, m) => n + m.chunk.length, 0)
    check('S1: the phone that started them gets at most 256 K a second per run', aBytes > 0 && aBytes <= 3 * (256 * 1024) * (secs + 1) + 50000, (aBytes / 1024 | 0) + ' KB in ' + secs.toFixed(1) + ' s')
    check('S1: and is told what was skipped', got.some((m) => m.type === 'actionOutput' && floods.includes(m.runId) && /skipped here/.test(m.chunk)))
    check('S1: the hub\'s memory stays bounded at its peak (3 floods, 2 phones, one not reading)', peak < 600 * 1024 * 1024, (peak / 1048576 | 0) + ' MB')
    check('S1: each run keeps at most its last 2 MB', floods.every((id) => srv.actions.runs.find((r) => r.runId === id).outLen <= 2 * 1024 * 1024))
    B.s._socket.resume()
    await sleep(500)
    const bBytes = B.g.filter((m) => m.type === 'actionOutput').reduce((n, m) => n + m.chunk.length, 0)
    check('S1: the phone not reading got no more than the rate allows, and caught up', bBytes <= 3 * (256 * 1024) * (secs + 1) + 50000, String(bBytes))
    check('S1: a phone not watching the runs gets none of their output, but does get actionEnd', !C.g.some((m) => m.type === 'actionOutput') && floods.every((id) => C.g.some((m) => m.type === 'actionEnd' && m.runId === id)))
    const lg2 = await askOn(C, { type: 'actionLog', runId: floods[0] })
    check('S1: actionLog gives the last 2 MB of a flood', lg2.ok && lg2.output.length > 1024 * 1024 && Buffer.byteLength(lg2.output) <= 2 * 1024 * 1024)
    const uw = await askOn(B, { type: 'actionWatch', runId: floods[0], on: false })
    const uw2 = await askOn(B, { type: 'actionWatch', runId: 'nope', on: true })
    check('S1: actionWatch on/off for a known run; an unknown run refused', uw.ok === true && uw2.ok === false)
    B.s.close()
    C.s.close()

    require('v8').setFlagsFromString('--expose-gc')
    const gc = require('vm').runInNewContext('gc')
    const keptNow = async () => {
      await until(() => srv.actions.runs.every((x) => x.status !== 'running'), 30000)
      await sleep(1500)
      got.length = 0
      gc(); gc()
      const m = process.memoryUsage()
      return m.heapUsed + m.external
    }
    const quickRound = async () => {
      const ids = []
      for (const name of ['quick1', 'quick2', 'quick3']) ids.push((await ask({ type: 'actionRun', chatId: 'c:' + ID, script: name })).runId)
      await until(() => ids.every((id) => got.find((m) => m.type === 'actionEnd' && m.runId === id)), 30000)
      return keptNow()
    }
    for (let i = 0; i < 7; i++) await quickRound()
    const keptRuns = srv.actions.runs.length
    const kept = []
    for (let i = 0; i < 3; i++) kept.push(await quickRound())
    const mbs = kept.map((x) => (x / 1048576).toFixed(1))
    check('S1: only the last 20 runs are kept', keptRuns === 20 && srv.actions.runs.length === 20, keptRuns + ' / ' + srv.actions.runs.length)
    check('S1: once 20 runs are kept, memory kept after a collection stops growing (3 rounds compared, 8 MB margin)',
      Math.max(...kept) - Math.min(...kept) < 8 * 1024 * 1024, mbs.join(', ') + ' MB')

    const sl = await ask({ type: 'actionRun', chatId: 'c:' + ID, script: 'sleep' })
    ws.close()
    await srv.close()
    check('the hub stopping stops every run', srv.actions.runs.find((x) => x.runId === sl.runId).status === 'stopped')
    check('the hub stopping deletes the pictures', fs.readdirSync(path.join(DATA, 'pc')).length === 0)
    other.kill()
    let left = null
    for (let i = 0; i < 10; i++) { try { fs.rmSync(app, { recursive: true, force: true }); left = null; break } catch (e) { left = e.code; await sleep(300) } }
    check('nothing is left running in the project folder (it can be deleted)', left === null, left)
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
