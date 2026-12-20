const w = require('./world')
const cp = require('child_process')
const fs = require('fs')
const path = require('path')
const fake = require('./fake-vscode')
const copy = require('../lib/copy')
const { places } = require('../lib/places')
const { createLife, remoteOutcome } = require('../lib/life')
const { check } = w

const lifeOf = (version) => createLife(places({ version, extensionPath: w.BUNDLE }), { startWaitMs: 30000 })
const rec = () => copy.readCurrent(path.join(w.ROOT, 'current.json'))
const settings = () => { try { return JSON.parse(fs.readFileSync(w.SETTINGS, 'utf8')) } catch { return null } }
const ourHooks = () => JSON.stringify((settings() || {}).hooks || {}).includes('claude-hub/hooks')
const PIPE = path.join(w.DATA, 'pipe')
const devicesFile = path.join(w.DATA, 'devices.json')

function addDevices() {
  const { Devices } = require(path.join(w.BUNDLE, 'hub', 'src', 'devices.js'))
  const d = new Devices(devicesFile)
  d.add('iPhone · Safari', 'Mozilla/5.0 (iPhone)')
  d.add('Android · Chrome', 'Mozilla/5.0 (Linux; Android 14) Mobile')
}
const deviceCount = () => { try { const j = JSON.parse(fs.readFileSync(devicesFile, 'utf8')); return (Array.isArray(j) ? j : j.devices || []).length } catch { return 0 } }

function ownAccess() {
  require(path.join(w.BUNDLE, 'hub', 'src', 'pipe', 'identity.js')).ensureIdentity(PIPE)
  fs.writeFileSync(path.join(PIPE, 'config.json'), JSON.stringify({ mode: 'own', enabled: true, relay: 'wss://relay.localhost:1', label: 'abcdefghij', domain: 'pc.localhost' }, null, 2))
}
const accessOn = () => { try { return JSON.parse(fs.readFileSync(path.join(PIPE, 'config.json'), 'utf8')).enabled === true } catch { return null } }

async function scriptsDuring(fn) {
  const seen = []
  const orig = cp.spawn
  cp.spawn = function (cmd, args, opts) { if (Array.isArray(args) && args[0]) seen.push(path.relative(path.join(w.ROOT), args[0]).replace(/\\/g, '/')); return orig.apply(this, arguments) }
  try { return { value: await fn(), seen } } finally { cp.spawn = orig }
}

async function main() {
  console.log('-- set up at 0.1.0, with the person\'s own settings, two devices and Remote access --')
  fs.mkdirSync(path.dirname(w.SETTINGS), { recursive: true })
  fs.writeFileSync(w.SETTINGS, JSON.stringify({ model: 'my-own', permissions: { allow: ['Bash(ls)'] }, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo mine' }] }] } }, null, 2))
  const L = lifeOf('0.1.0')
  check('set up', (await L.setup()).result === 'done')
  addDevices()
  ownAccess()
  check('before: our hooks in, start with Windows on, Hub running, two devices', ourHooks() && !!w.shortcut() && !!(await w.hubStatus()) && deviceCount() === 2)

  console.log('-- Disable, record kept --')
  const told = []
  const d = await L.disable({ onStep: (s) => told.push(s.step + ':' + s.state) })
  check('every step done and told in order, the quick local ones first', d.result === 'done' && told.join() === 'access:running,access:done,windows:running,windows:done,devices:running,devices:done,hooks:running,hooks:done,stop:running,stop:done', told.join() + ' ' + JSON.stringify(d))
  check('no step for the record when not asked', !told.some((t) => t.startsWith('record')))
  check('every device removed', deviceCount() === 0)
  check('Remote access off, its files and identity kept', accessOn() === false && fs.existsSync(path.join(PIPE, 'config.json')))
  const s1 = settings()
  check('our hooks out, the person\'s own settings and own hook untouched', !ourHooks() && s1.model === 'my-own' && s1.permissions.allow[0] === 'Bash(ls)' && JSON.stringify(s1.hooks).includes('echo mine'))
  check('start with Windows off, Hub stopped', !w.shortcut() && !(await w.busy()))
  const r1 = rec()
  check('the record says disabled, kept, finished', r1.disabled && r1.disabled.kept === true && r1.disabled.finished === true && r1.startWithWindows === false && r1.setUp === true)

  console.log('-- nothing starts while switched off --')
  const e1 = await L.ensure()
  check('ensure (VS Code starting, the Start command) says disabled and starts nothing', e1.result === 'disabled' && !(await w.busy()), JSON.stringify(e1))
  fake.clear()
  const win = fake.window({ version: '0.1.0' })
  const wr = await win.ready
  check('a new window: disabled, nothing started, nothing said', wr && wr.result === 'disabled' && !(await w.busy()) && fake.messages.length === 0, JSON.stringify(wr) + JSON.stringify(fake.messages))
  const st = await fake.commands['awaydesk.start']()
  check('the Start command: disabled, nothing started', st.result === 'disabled' && !(await w.busy()))
  const su = await fake.setUpPc()
  check('the Set up command: disabled, nothing started, no hooks', su.result === 'disabled' && !(await w.busy()) && !ourHooks())
  const sw = await L.startWithWindows(true)
  check('start with Windows on is refused while switched off', sw.result === 'disabled' && !w.shortcut())
  check('the status bar item is hidden while disabled', !win.ext._test.item().shown, win.ext._test.item().text)
  win.close()

  console.log('-- the extension updated to 0.1.1 while switched off --')
  const L1 = lifeOf('0.1.1')
  const u = await L1.ensure()
  check('the new copy is brought onto the PC and recorded, nothing started', u.result === 'disabled' && u.update === 'copied' && rec().version === '0.1.1' && fs.existsSync(path.join(w.ROOT, '0.1.1')) && !(await w.busy()) && !w.shortcut(), JSON.stringify(u))
  check('still switched off, the older copy gone', rec().disabled.finished === true && !fs.existsSync(path.join(w.ROOT, '0.1.0')))
  const old = await L.ensure()
  check('a window still on 0.1.0 starts nothing either', old.result === 'disabled' && !(await w.busy()))

  console.log('-- Turn on, record kept --')
  const t1 = []
  const { value: on, seen } = await scriptsDuring(() => L1.turnOn({ onStep: (s) => t1.push(s.step + ':' + s.state) }))
  check('every step done and told, the hooks and start with Windows last', on.result === 'done' && t1.join() === 'start:running,start:done,access:running,access:done,hooks:running,hooks:done,windows:running,windows:done', t1.join() + ' ' + JSON.stringify(on))
  check('no new registration: the Hub\'s setup never ran', !seen.some((s) => /pipe\/setup\.js/.test(s)) && on.needsSetup === false, seen.join())
  const s2 = settings()
  check('hooks back in, the person\'s own settings still there', ourHooks() && s2.model === 'my-own' && JSON.stringify(s2.hooks).includes('echo mine'))
  const hs = await w.hubStatus()
  check('the new copy runs, start with Windows on, Remote access on, disabled cleared', hs && hs.hub.folder === path.join(w.ROOT, '0.1.1', 'hub') && !!w.shortcut() && accessOn() === true && !rec().disabled && rec().startWithWindows === true)
  check('ensure afterwards finds it running', (await L1.ensure()).result === 'running')

  console.log('-- two windows Disable at once --')
  addDevices()
  const both = await Promise.all([L1.disable(), lifeOf('0.1.1').disable()])
  check('both end done, one after the other, all off', both.every((r) => r.result === 'done') && both.some((r) => r.waited) && deviceCount() === 0 && !(await w.busy()) && !ourHooks() && !w.shortcut(), JSON.stringify(both.map((r) => [r.result, r.waited, r.failed])))

  console.log('-- Claude Code\'s settings file not valid JSON: left as it is, not a failure --')
  await L1.turnOn()
  const keep = fs.readFileSync(w.SETTINGS)
  fs.writeFileSync(w.SETTINGS, '{ not json')
  const pj = []
  const pf = await L1.disable({ onStep: (s) => pj.push(s) })
  const hk = pj.find((s) => s.step === 'hooks' && s.state !== 'running')
  check('Disable is done, the hooks step says left alone, the file is byte for byte as it was', pf.result === 'done' && hk.state === 'skipped' && hk.leftAlone === true && fs.readFileSync(w.SETTINGS, 'utf8') === '{ not json' && !(await w.busy()) && !w.shortcut(), JSON.stringify(pf) + JSON.stringify(hk))
  const tj = await L1.turnOn()
  check('Turn on says the hooks were left alone, and is on otherwise', tj.result === 'done' && tj.hooks === 'left-alone' && fs.readFileSync(w.SETTINGS, 'utf8') === '{ not json' && !!(await w.hubStatus()) && !!w.shortcut(), JSON.stringify(tj))
  fs.writeFileSync(w.SETTINGS, keep)
  await L1.turnOn()

  console.log('-- a start-with-Windows entry that cannot be deleted, then the next start of VS Code --')
  const stuck = path.join(w.STARTUP, w.MAC ? w.ENTRY : 'Claude Hub.vbs')
  fs.rmSync(stuck, { force: true })
  fs.mkdirSync(stuck, { recursive: true })
  const pw = await L1.disable()
  check('the windows step fails, the others still run: partly, Hub stopped, hooks out', pw.result === 'partly' && pw.failed.join() === 'windows' && !(await w.busy()) && !ourHooks(), JSON.stringify(pw))
  check('the record says not finished; a start of VS Code starts nothing and says so', rec().disabled.finished === false && (await L1.ensure()).unfinished === true && !(await w.busy()))
  fs.rmSync(stuck, { recursive: true, force: true })
  fake.clear()
  const win3 = fake.window({ version: '0.1.1' })
  const w3 = await win3.ready
  win3.close()
  check('the next start of VS Code finishes it, quietly: finished, nothing said, nothing running', rec().disabled.finished === true && w3.finished === true && fake.messages.length === 0 && !(await w.busy()), JSON.stringify(w3) + JSON.stringify(fake.messages))

  console.log('-- cut off half way (written first, then the Hub left running) --')
  await L1.turnOn()
  const cur = rec()
  copy.writeCurrent(path.join(w.ROOT, 'current.json'), Object.assign({}, cur, { disabled: { at: new Date().toISOString(), kept: true, finished: false }, startWithWindows: false }))
  const cut = await lifeOf('0.1.1').ensure()
  check('a start of VS Code after the cut: disabled and unfinished, nothing reinstalled', cut.result === 'disabled' && cut.unfinished === true && ourHooks())
  const fin = await L1.disable()
  check('Disable again: done, everything off', fin.result === 'done' && !(await w.busy()) && !ourHooks() && !w.shortcut() && accessOn() === false)

  console.log('-- Turn on cut off before the end, then Turn on again --')
  copy.writeCurrent(path.join(w.ROOT, 'current.json'), Object.assign({}, rec()))
  const ok2 = await L1.turnOn()
  check('Turn on again from a half-on PC (a run was cut off) ends done', ok2.result === 'done' && !!(await w.hubStatus()) && !rec().disabled)

  console.log('-- ticked: this PC\'s record deleted --')
  const dt = []
  const dd = await L1.disable({ deleteRecord: true, onStep: (s) => dt.push(s.step + ':' + s.state) })
  check('the record step runs after the devices and before the hooks; the relay not reached: failed, partly', dd.result === 'partly' && dd.failed.join() === 'record' && dt.join().includes('devices:done,record:running,record:failed,hooks:running'), dt.join() + ' ' + JSON.stringify(dd))
  check('not deleted: the record says kept, and the wish to delete is remembered', accessOn() === false && rec().disabled.kept === true && dd.kept === true && rec().disabled.deleteAsked === true, JSON.stringify(rec().disabled))
  const dt2 = []
  const dd2 = await L1.disable({ onStep: (s) => dt2.push(s.step + ':' + s.state) })
  check('Disable again without the box ticked tries the delete again', dt2.includes('record:running') && dd2.failed.includes('record'), dt2.join())
  fs.rmSync(PIPE, { recursive: true, force: true })
  const dd3 = await L1.disable({ finish: true })
  check('the next finish ends it: not kept, finished, no wish left', dd3.result === 'done' && rec().disabled.kept === false && rec().disabled.finished === true && !rec().disabled.deleteAsked, JSON.stringify(dd3))
  check('a finish with nothing unfinished does nothing', (await L1.disable({ finish: true })).result === 'already')
  const t3 = await L1.turnOn()
  check('Turn on after that: the Hub runs, Remote access is a whole new setup', t3.result === 'done' && t3.needsSetup === true && t3.remote === 'needs-setup' && !!(await w.hubStatus()) && !rec().disabled, JSON.stringify(t3))

  console.log('-- forget with the Hub stopped (what the uninstall needs while switched off) --')
  fs.rmSync(PIPE, { recursive: true, force: true })
  ownAccess()
  await L1.disable()
  check('switched off, Hub stopped, Remote access files there', !(await w.busy()) && fs.existsSync(path.join(PIPE, 'config.json')))
  const node = w.nodeIn(w.ROOT, '0.1.1')
  const hubDir = path.join(w.ROOT, '0.1.1', 'hub')
  const fg = cp.spawnSync(fs.existsSync(node) ? node : process.execPath, [path.join(hubDir, 'src', 'pipe', 'setup.js'), 'forget', '--json'], { cwd: hubDir, env: process.env, encoding: 'utf8', timeout: 90000 })
  check('pipe/setup.js forget works with the Hub stopped: it runs to the end, exit 0, nothing started', fg.status === 0 && /"step":"done","ok":true/.test(fg.stdout) && !(await w.busy()), (fg.stdout || '') + (fg.stderr || ''))

  console.log('-- what Turn on says of Remote access --')
  const now = Date.now()
  const out = (ph) => remoteOutcome(ph, now).outcome
  check('not set up: needs setup', out(null) === 'needs-setup' && out({ setUp: false }) === 'needs-setup')
  const rf = remoteOutcome({ setUp: true, on: true, state: 'problem', problem: 'x', service: { kind: 'refused', lastError: { code: 'invite-needed', text: 'A new code is needed.' } } }, now)
  check('refused for good (record dropped and the certificate ended): refused, with the Hub\'s sentence', rf.outcome === 'refused' && rf.text === 'A new code is needed.', JSON.stringify(rf))
  check('certificate ended, record there: renewing', out({ setUp: true, on: true, state: 'problem', cert: { expiresAt: now - 1 }, service: { kind: 'plain' } }) === 'renewing')
  check('certificate valid: on or connecting', out({ setUp: true, on: true, state: 'on', cert: { expiresAt: now + 1e9 } }) === 'on' && out({ setUp: true, on: true, state: 'connecting' }) === 'connecting')
  const pb = remoteOutcome({ setUp: true, on: true, state: 'problem', problem: 'The relay refused this PC\'s pass.', cert: { expiresAt: now + 1e9 }, service: { kind: 'plain' } }, now)
  check('a problem that waiting does not mend: problem, with the Hub\'s sentence (not connecting)', pb.outcome === 'problem' && pb.text === 'The relay refused this PC\'s pass.', JSON.stringify(pb))
  const wm = remoteOutcome({ setUp: true, on: true, state: 'problem', warning: 'The certificate does not match.', cert: { expiresAt: now + 1e9 } }, now)
  check('a warning only (mismatch, certificate refused): problem with that sentence', wm.outcome === 'problem' && wm.text === 'The certificate does not match.', JSON.stringify(wm))

  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
