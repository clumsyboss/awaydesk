const w = require('./world')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const fake = require('./fake-vscode')
const { fakeHub, engineOf, GOOD } = require('./fake-hub')
const { check, until } = w

const SW_ID = 'clumsyboss.account-switcher-claude-code'
const AD_ID = 'clumsyboss.awaydesk'
const INSTALL = 'workbench.extensions.installExtension'

function skip(why) {
  console.log('  SKIPPED joint test: ' + why)
  console.log('\n0 passed, 0 failed')
  process.exit(0)
}

function widen(vscode, root) {
  const settings = { claudeswitcher: { root, trackAllAccounts: false, checkForUpdates: false }, claudeCode: {} }
  vscode.ConfigurationTarget = vscode.ConfigurationTarget || { Global: 1 }
  vscode.ThemeIcon = vscode.ThemeIcon || class { constructor(id) { this.id = id } }
  vscode.Uri.parse = vscode.Uri.parse || ((s) => ({ toString() { return String(s) } }))
  vscode.env.appRoot = path.join(w.WORLD, 'editor', 'resources', 'app')
  vscode.env.openExternal = async () => true
  Object.assign(vscode.workspace, {
    workspaceFolders: [],
    getConfiguration: (section) => ({
      get: (k) => (settings[section] || {})[k],
      update: async (k, v) => { settings[section] = Object.assign({}, settings[section] || {}, { [k]: v }) },
      inspect: () => undefined,
    }),
    onDidChangeConfiguration: () => ({ dispose() {} }),
  })
  Object.assign(vscode.window, {
    registerWebviewViewProvider: () => ({ dispose() {} }),
    registerWebviewPanelSerializer: () => ({ dispose() {} }),
    showQuickPick: async () => undefined,
    showInputBox: async () => undefined,
    showOpenDialog: async () => undefined,
    createTerminal: () => ({ show() {}, sendText() {}, dispose() {} }),
  })
  const makePanel = vscode.window.createWebviewPanel
  vscode.window.createWebviewPanel = (...a) => Object.assign(makePanel(...a), { onDidChangeViewState: () => ({ dispose() {} }) })
}

function loadSwitcher(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const ext = require(path.join(dir, 'extension.js'))
  const claudeLib = require(path.join(dir, 'lib', 'claude.js'))
  claudeLib.authStatus = () => ({ ok: false, error: 'not in the joint test' })
  claudeLib.resolveBin = () => path.join(w.WORLD, 'no-claude.exe')
  require(path.join(dir, 'lib', 'live.js')).fetchUsage = async () => ({ ok: false, reason: 'offline in the joint test' })
  const tracker = require(path.join(dir, 'lib', 'tracker.js'))
  tracker._test.transport.refresh = async () => ({ status: 0, body: '' })
  tracker._test.transport.fetchUsage = async () => ({ ok: false, reason: 'offline in the joint test' })
  const offline = async () => ({ status: 0, error: 'no network in the joint test' })
  const t = ext._test
  const call = (name, ...a) => { if (typeof t[name] === 'function') t[name](...a) }
  call('setUpdateRequest', offline)
  call('setPhoneRequest', offline)
  call('setTrackerAuto', false)
  call('setLoginAuto', false)
  call('setLiveUsageRun', async () => ({ ok: false, reason: 'offline in the joint test' }))
  call('setKeepAliveRun', async () => ({ ok: false }))
  call('setKickoffRun', async () => ({ ok: false }))
  call('setAsker', async () => undefined)
  call('setNoticesInPage', false)
  const state = new Map()
  const ctx = {
    subscriptions: [],
    extension: { id: SW_ID, packageJSON: pkg },
    extensionPath: dir,
    globalStorageUri: { fsPath: path.join(w.WORLD, 'editor', 'User', 'globalStorage', SW_ID) },
    globalState: { get: (k) => state.get(k), update: async (k, v) => { state.set(k, v) }, keys: () => [...state.keys()] },
  }
  const close = () => { ext.deactivate(); for (const d of ctx.subscriptions.splice(0)) { try { d.dispose() } catch {  } } }
  return { pkg, ext, ctx, state, close }
}

const brief = (s) => JSON.stringify(s && { engine: s.engine, stage: s.stage, platform: s.platform, waiting: s.waiting, update: s.update, say: s.say, disabled: s.disabled, problem: s.problem, devices: (s.devices || []).length, pairing: !!s.pairing })

async function main() {
  const src = process.env.SWITCHER_SRC
  if (!src) skip('SWITCHER_SRC is not set (set it to an exported copy of the Switcher\'s branch to run this file)')
  const SW = path.resolve(src)
  if (!fs.existsSync(path.join(SW, 'extension.js')) || !fs.existsSync(path.join(SW, 'lib', 'remote-contract.js'))) {
    skip('SWITCHER_SRC (' + SW + ') has no extension.js with lib/remote-contract.js')
  }

  process.env.FAKE_HOME_DIR = process.env.HOME
  require(path.join(SW, 'test', 'fake-security.js'))
  const root = path.join(w.WORLD, 'switcher root')
  fs.mkdirSync(root, { recursive: true })
  widen(fake.vscode, root)

  const contract = require('../lib/remote-contract')
  const FT = require('../lib/remote').firstTimeText()
  const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
  check('the two copies of the contract file are the same', hash(path.join(SW, 'lib', 'remote-contract.js')) === hash(path.join(__dirname, '..', 'lib', 'remote-contract.js')))

  const S = loadSwitcher(SW)
  const sw = S.ext
  const adPkg = require('../package.json')
  const R = () => sw._test.remote()
  const st = () => R().state()

  const calls = []
  const exec = fake.vscode.commands.executeCommand
  fake.vscode.commands.executeCommand = (id, ...a) => { calls.push({ id, a }); return exec(id, ...a) }
  const installs = () => calls.filter((c) => c.id === INSTALL).map((c) => c.a[0])
  const acts = (action) => calls.filter((c) => c.id === contract.COMMANDS.awaydesk && c.a[0] && c.a[0].op === 'act' && c.a[0].action === action).map((c) => c.a[0])
  const opens = (reason) => calls.filter((c) => c.id === contract.COMMANDS.switcher && c.a[0] && c.a[0].op === 'open' && c.a[0].reason === reason)
  const forget = () => { calls.length = 0 }

  let h = null
  let adWin = null
  let adExt = null
  const openAwaydesk = (o) => {
    o = o || {}
    adWin = fake.window({ version: adPkg.version, platform: o.platform,
      before: (ext) => { if (!o.platform) ext._test.setRemoteMs({ engine: engineOf(h), fastMs: 20, slowMs: 200 }) } })
    return adWin
  }
  const closeAwaydesk = () => { if (adWin) adWin.close(); adWin = null }
  const installAwaydesk = (o) => {
    adExt = fake.install({ id: AD_ID, packageJSON: adPkg, extensionKind: 1, activate: async () => { openAwaydesk(o); await adWin.ready } })
    return adExt
  }
  let installFails = null
  fake.vscode.commands.registerCommand(INSTALL, async (id) => {
    if (installFails) throw new Error(installFails)
    if (id === AD_ID && !fake.installed.some((x) => x.id === AD_ID)) await installAwaydesk().activate()
  })

  let swExt = fake.install({ id: SW_ID, packageJSON: S.pkg, extensionKind: 2, activate: () => sw.activate(S.ctx) })
  check('the Switcher\'s command is contributed, so calling it activates the Switcher', swExt.contributes.includes(contract.COMMANDS.switcher))
  const waitFor = (fn, ms) => until(() => { const s = st(); return fn(s) ? s : null }, ms || 10000)

  console.log('-- a new PC: Get started, the first-time text, the tick, setup, the code, a device, the list --')
  h = fakeHub(); h.down = true; h.script = () => GOOD
  await swExt.activate()
  sw._test.setRemotePlatform('win32')
  await R().page({ type: 'remoteOpen' }, 'tab')
  let s = st()
  check('no Awaydesk yet: the pop-up offers Get started (Awaydesk missing, stage new, Windows)', s.engine === 'missing' && s.stage === 'new' && s.platform === 'windows' && !s.say, brief(s))
  await R().page({ type: 'remoteStart' }, 'tab')
  check('Get started asks the editor to install Awaydesk by its id, once', installs().join() === AD_ID, installs().join())
  s = await waitFor((x) => x.engine === 'ready' && x.waiting === true)
  check('Awaydesk installed and answering: the first-time text, waiting for the tick', !!s && s.stage === 'new' && s.firstTime && s.firstTime.version === FT.version && s.firstTime.points.length === FT.points.length, brief(s))
  check('nothing is set up before the tick, and no start was sent', h.life.length === 0 && h.setups.length === 0 && acts('start').length === 0, JSON.stringify(h.life))
  await R().page({ type: 'remoteStart', agreed: FT.version }, 'tab')
  check('the tick\'s Continue sends one start carrying the version of the text shown', acts('start').length === 1 && JSON.stringify(acts('start')[0].args) === JSON.stringify({ agreed: FT.version }), JSON.stringify(acts('start')))
  s = await waitFor((x) => x.stage === 'ready' && !!x.pairing)
  check('set up: ready, and the code to scan shows at once since the pop-up is open', !!s && /^https:\/\//.test(s.pairing.url) && Array.isArray(s.pairing.qr) && s.pairing.qr.length > 20 && !s.problem, brief(s))
  check('the PC was set up once through the engine, with the certificate after it', h.life.join() === 'setup' && h.setups.length === 1, JSON.stringify(h.life))
  check('the agreement is recorded with the version (Awaydesk\'s store)', fake.shared.get(require('../lib/remote').AGREED) === FT.version)
  h.devices = [{ id: 'dev-1', name: 'iPhone', kind: 'phone', createdAt: Date.now() }]
  s = await waitFor((x) => x.devices.length === 1)
  check('a device connects: the list shows it with its name, its kind and when', !!s && s.devices[0].name === 'iPhone' && s.devices[0].kind === 'phone' && typeof s.devices[0].when === 'string', brief(s))
  check('while the pop-up is open Awaydesk shows no notification of its own', fake.said(/A new device can now reach this PC/).length === 0)

  console.log('-- Disable Awaydesk, keeping the record, then Turn on --')
  await R().page({ type: 'remoteDisable', deleteRecord: false }, 'tab')
  s = await waitFor((x) => x.stage === 'disabled')
  check('disabled: the record kept, no device can reach the PC, no problem', !!s && s.disabled && s.disabled.kept === true && s.devices.length === 0 && !s.problem, brief(s))
  forget()
  await R().page({ type: 'remoteStart' }, 'tab')
  check('Turn on sends start with nothing else', acts('start').length === 1 && JSON.stringify(acts('start')[0].args) === '{}', JSON.stringify(acts('start')))
  s = await waitFor((x) => x.stage === 'ready')
  check('turned on: ready again, by the quick Turn on, without setting the PC up again', !!s && h.life.join() === 'setup,disable,turnOn' && h.setups.length === 1 && !s.problem, JSON.stringify(h.life) + ' ' + brief(s))

  console.log('-- Disable Awaydesk with the record deleted, then a new start --')
  await R().page({ type: 'remoteDisable', deleteRecord: true }, 'tab')
  s = await waitFor((x) => x.stage === 'disabled')
  check('disabled, the record deleted', !!s && s.disabled && s.disabled.kept === false && !s.problem, brief(s))
  check('the text was agreed to already, so no tick is asked again', !s.waiting && s.seen === FT.version, brief(s))
  forget()
  await R().page({ type: 'remoteStart' }, 'tab')
  check('the new start carries the version of the text agreed to', acts('start').length === 1 && JSON.stringify(acts('start')[0].args) === JSON.stringify({ agreed: FT.version }), JSON.stringify(acts('start')))
  s = await waitFor((x) => x.stage === 'ready' && !!x.pairing)
  check('set up again in full (a new certificate), ready, with a new code', !!s && h.setups.length === 2 && !s.problem, brief(s) + ' ' + h.setups.length)
  await R().page({ type: 'remoteClose' }, 'tab')

  console.log('-- the Switcher missing, or turned off --')
  S.close()
  fake.uninstall(SW_ID)
  fake.clear()
  forget()
  let r = await fake.commands['awaydesk.pair']()
  await adWin.ext._test.prompt()
  let said = fake.said(/Switcher for Claude Code/)
  check('Awaydesk\'s Remote access command says the Switcher is turned off or not installed, with one button', said.length === 1 && said[0].text === adWin.ext.SAY.noSwitcher && said[0].buttons.join() === 'Show Switcher', JSON.stringify(said))
  check('its status bar knows the Switcher is not there', adWin.ext._test.switcherKind() === 'off')
  fake.answer(/turned off or not installed/, 'Show Switcher')
  r = await fake.commands['awaydesk.pair']()
  await adWin.ext._test.prompt()
  check('its button shows the Switcher in the Extensions view', calls.some((c) => c.id === 'extension.open' && c.a[0] === SW_ID), JSON.stringify(calls.map((c) => c.id)))

  console.log('-- an old Switcher (1.5.4) and the new Awaydesk --')
  const old = process.env.SWITCHER_OLD_SRC ? path.resolve(process.env.SWITCHER_OLD_SRC) : null
  if (!old || !fs.existsSync(path.join(old, 'extension.js'))) console.log('  (not run: SWITCHER_OLD_SRC is not set to a copy of the Switcher 1.5.4)')
  else {
    const O = loadSwitcher(old)
    check('the old Switcher is 1.5.4 and contributes no Remote access command', O.pkg.version === '1.5.4' && !(O.pkg.contributes.commands || []).some((c) => c.command === contract.COMMANDS.switcher))
    const oldExt = fake.install({ id: SW_ID, packageJSON: O.pkg, extensionKind: 2, activate: () => O.ext.activate(O.ctx) })
    await oldExt.activate()
    O.ext._test.setPhonePlatform('win32')
    fake.clear()
    forget()
    fake.answer(/too old/, 'Update the Switcher')
    await O.ext._test.onPageMessage({ type: 'phoneAction' })
    await adWin.ext._test.prompt()
    check('1.5.4\'s phone button runs Awaydesk\'s command awaydesk.pair', calls.some((c) => c.id === 'awaydesk.pair'), JSON.stringify(calls.map((c) => c.id)))
    said = fake.said(/Switcher for Claude Code/)
    check('Awaydesk answers it: the Switcher is too old, with the button "Update the Switcher" (the pop-up\'s word)', said.length >= 1 && said[0].text === adWin.ext.SAY.switcherOld && said[0].buttons.join() === 'Update the Switcher', JSON.stringify(said))
    check('the button installs the newest Switcher, then says to restart the extensions', installs().join() === SW_ID && fake.said(/is updated\. Restart the extensions/).length === 1, installs().join())
    check('the old Switcher shows no message of its own about it', !fake.messages.some((m) => /could not start connecting/.test(m.text)))
    closeAwaydesk()
    fake.shared.delete('awaydesk.toldSwitcher')
    fake.shared.delete('awaydesk.openedOnInstall')
    fake.clear()
    openAwaydesk(); await adWin.ready; await adWin.ext._test.openedOnInstall(); await adWin.ext._test.prompt()
    check('Awaydesk\'s first start beside 1.5.4 says the Switcher is too old, once', fake.said(/this version is too old/).length === 1, JSON.stringify(fake.messages))
    closeAwaydesk()
    openAwaydesk(); await adWin.ready; await adWin.ext._test.openedOnInstall(); await adWin.ext._test.prompt()
    check('and not again at the next start', fake.said(/this version is too old/).length === 1)
    O.close()
    fake.uninstall(SW_ID)
  }

  console.log('-- Awaydesk too old for the Switcher, and the Switcher too old for Awaydesk --')
  swExt = fake.install({ id: SW_ID, packageJSON: S.pkg, extensionKind: 2, activate: () => sw.activate(S.ctx) })
  sw._test.resetRemote()
  await swExt.activate()
  sw._test.setRemotePlatform('win32')
  fake.clear()
  const adReal = fake.commands[contract.COMMANDS.awaydesk]
  delete fake.commands[contract.COMMANDS.awaydesk]
  forget()
  await R().page({ type: 'remoteOpen' }, 'tab')
  s = st()
  check('Awaydesk without Remote access (0.1.0): the face "Update Awaydesk" with its button', s.engine === 'tooOld' && s.update === 'awaydesk' && s.say && s.say.title === 'Update Awaydesk' && s.say.button === 'Update Awaydesk', brief(s))
  installFails = 'test: no store here'
  await R().page({ type: 'remoteStart' }, 'tab')
  check('its button asks the editor to install Awaydesk\'s newest version (and nothing else)', installs().length >= 1 && installs().every((id) => id === AD_ID), installs().join())
  installFails = null
  await R().page({ type: 'remoteClose' }, 'tab')
  const later = { v: 2, min: 2, version: 'later', platform: 'windows' }
  let stub = fake.vscode.commands.registerCommand(contract.COMMANDS.awaydesk, () => later)
  sw._test.resetRemote(); sw._test.setRemotePlatform('win32')
  forget()
  await R().page({ type: 'remoteOpen' }, 'tab')
  s = st()
  check('an Awaydesk that needs a newer Switcher: the face "Update the Switcher" with its button', s.engine === 'tooOld' && s.update === 'switcher' && s.say && s.say.button === 'Update the Switcher', brief(s))
  await R().page({ type: 'remoteStart' }, 'tab')
  s = st()
  check('its button installs the Switcher\'s newest version, then asks for a reload', installs().join() === SW_ID && s.engine === 'reload' && s.say && /Reload/.test(s.say.title), brief(s))
  await R().page({ type: 'remoteClose' }, 'tab')
  stub.dispose()
  check('the real Awaydesk command is back', fake.commands[contract.COMMANDS.awaydesk] === adReal)
  check('to a Switcher that needs contract 2, the real Awaydesk is too old: that Switcher shows "Update Awaydesk"', contract.verdict({ v: 2, min: 2, version: 'later' }, await adReal(contract.request('hello'))) === contract.VERDICTS.updateOther)
  check('and the real Switcher is too old for an Awaydesk that needs contract 2', contract.verdict({ v: 2, min: 2, version: 'later' }, await fake.commands[contract.COMMANDS.switcher](contract.request('hello'))) === contract.VERDICTS.updateOther)
  const swReal = fake.commands[contract.COMMANDS.switcher]
  stub = fake.vscode.commands.registerCommand(contract.COMMANDS.switcher, () => contract.failure(contract.ERRORS.tooOld, 'This side needs contract 2 or later.'))
  fake.clear()
  r = await fake.commands['awaydesk.pair']()
  check('a later Switcher that refuses contract 1: Awaydesk\'s command adds no message of its own (that Switcher\'s face says it)', r && !r.opened && !r.missing && fake.messages.length === 0, JSON.stringify(r) + JSON.stringify(fake.messages))
  stub.dispose()
  check('the real Switcher command is back', fake.commands[contract.COMMANDS.switcher] === swReal)

  console.log('-- Awaydesk installed first (from the store): the pop-up is asked to open, once --')
  closeAwaydesk()
  S.close()
  fake.uninstall(AD_ID)
  fake.uninstall(SW_ID)
  fake.shared.clear()
  S.state.clear()
  sw._test.resetRemote()
  fake.clear()
  forget()
  h = fakeHub(); h.down = true
  swExt = fake.install({ id: SW_ID, packageJSON: S.pkg, extensionKind: 2, activate: () => sw.activate(S.ctx) })
  installAwaydesk()
  await adExt.activate()
  check('Awaydesk\'s first push activates the Switcher', !!(await until(() => swExt.isActive === true, 10000)))
  r = await adWin.ext._test.openedOnInstall()
  check('Awaydesk asks the Switcher to open its pop-up with the reason "installed", and the Switcher says it opened', r && r.opened === true && opens('installed').length === 1, JSON.stringify(r))
  check('both remember it: Awaydesk and the Switcher', fake.shared.get('awaydesk.openedOnInstall') === true && S.state.get('claudeswitcher.remoteOpenedOnInstall') === true)
  check('nothing about the Switcher is said by Awaydesk', fake.said(/Switcher for Claude Code/).length === 0)
  const swOut = fake.outputs.find((o) => o.name === 'Switcher for Claude Code')
  check('the Switcher really started (its output channel says activated)', swOut && swOut.lines.some((l) => /activated; edition=/.test(l)), swOut && swOut.lines.slice(-3).join(' | '))
  closeAwaydesk()
  openAwaydesk(); await adWin.ready; await adWin.ext._test.openedOnInstall()
  check('the next start of Awaydesk does not ask again', opens('installed').length === 1)
  sw._test.freshRemoteOpen(true)
  check('a Switcher asked again after it opened once says no', JSON.stringify(await fake.commands[contract.COMMANDS.switcher](contract.request('open', { reason: 'installed' }))) === JSON.stringify({ v: 1, opened: false }))

  console.log('-- the hidden commands themselves --')
  const toSwitcher = (req) => fake.vscode.commands.executeCommand(contract.COMMANDS.switcher, req)
  const toAwaydesk = (req) => fake.vscode.commands.executeCommand(contract.COMMANDS.awaydesk, req)
  let a = await toSwitcher(contract.request('hello'))
  check('the Switcher\'s hello is { v, min, version } with its own version', JSON.stringify(a) === JSON.stringify({ v: 1, min: 1, version: S.pkg.version }), JSON.stringify(a))
  a = await toAwaydesk(contract.request('hello'))
  check('Awaydesk\'s hello is { v, min, version, platform } with its own version', a && a.v === 1 && a.min === 1 && a.version === adPkg.version && a.platform === (w.MAC ? 'mac' : 'windows'), JSON.stringify(a))
  a = await toSwitcher(contract.request('act', { action: 'start' }))
  check('the Switcher answers "unknown op" to an op that is Awaydesk\'s', a.error && a.error.code === contract.ERRORS.unknownOp, JSON.stringify(a))
  a = await toAwaydesk(contract.request('nonsense'))
  check('Awaydesk answers "unknown op"', a.error && a.error.code === contract.ERRORS.unknownOp)
  a = await toAwaydesk(contract.request('state'))
  check('Awaydesk answers state with its whole state (not set up here: stage new)', a.v === 1 && a.state && a.state.stage === 'new' && a.state.platform === (w.MAC ? 'mac' : 'windows') && typeof a.state.firstTime === 'object', JSON.stringify(a).slice(0, 300))
  forget()
  a = await toSwitcher(contract.request('changed', { state: a.state }))
  check('the Switcher answers ok to the state Awaydesk pushed', JSON.stringify(a) === JSON.stringify({ v: 1, ok: true }), JSON.stringify(a))
  check('and then asks Awaydesk for its state itself (a push is a hint)', !!(await until(() => calls.some((c) => c.id === contract.COMMANDS.awaydesk && c.a[0] && c.a[0].op === 'state'), 10000)))
  a = await toSwitcher(contract.request('changed', { state: [] }))
  check('a pushed state that is not one is a bad request', a.error && a.error.code === contract.ERRORS.badRequest, JSON.stringify(a))
  a = await toSwitcher(contract.request('open', { reason: 'newDevice' }))
  check('open for a reason the plan does not name: not opened', JSON.stringify(a) === JSON.stringify({ v: 1, opened: false }), JSON.stringify(a))
  a = await toSwitcher(contract.request('open', {}))
  check('open without a reason: a bad request', a.error && a.error.code === contract.ERRORS.badRequest, JSON.stringify(a))
  sw._test.freshRemoteOpen(true)
  fake.clear()
  a = await fake.commands['awaydesk.pair']()
  check('the Connect command of Awaydesk reaches the open of the Switcher, and Awaydesk says nothing itself', a && a.result === 'opened' && !fake.messages.some((m) => m.text === adWin.ext.SAY.noSwitcher), JSON.stringify(a))

  console.log('-- Awaydesk on Mac or Linux --')
  closeAwaydesk()
  openAwaydesk({ platform: 'linux' }); await adWin.ready
  sw._test.resetRemote(); sw._test.setRemotePlatform('linux')
  forget()
  await R().page({ type: 'remoteOpen' }, 'tab')
  await R().page({ type: 'remoteStart' }, 'tab')
  s = st()
  check('the pop-up knows Awaydesk is on another system, and Get started sends nothing and installs nothing', s.platform === 'other' && s.engine === 'ready' && acts('start').length === 0 && installs().length === 0, brief(s))
  await R().page({ type: 'remoteClose' }, 'tab')
  closeAwaydesk()

  check('neither side registers a probe', !Object.keys(fake.commands).some((id) => /probe/i.test(id)))
  check('nothing the person would see named the contract or a hello', fake.messages.every((m) => !/hello|contract/i.test(m.text)))
  S.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
