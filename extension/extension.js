const vscode = require('vscode')
const contract = require('./lib/remote-contract')
const { places } = require('./lib/places')
const { createLife } = require('./lib/life')
const hub = require('./lib/hub')
const remote = require('./lib/remote')
const summary = require('./lib/summary')
const { removeAll } = require('./lib/remove')
const editors = require('./lib/editors')

const OPENED_ON_INSTALL = 'awaydesk.openedOnInstall'
const TOLD_SWITCHER = 'awaydesk.toldSwitcher'
const TOLD_NOT_WINDOWS = 'awaydesk.toldNotWindows'
const UPDATE = 'Update the Switcher'
const SHOW = 'Show Switcher'

let platform = process.platform
const SYSTEMS = ['win32', 'darwin']
const systemName = () => (platform === 'win32' ? 'windows' : platform === 'darwin' ? 'mac' : 'other')
const startingAt = () => (platform === 'darwin' ? 'starting when you log in to this Mac' : 'starting with Windows')
let remoteMs = null
let controller = null
let ready = Promise.resolve()
let out = null
let ctx = null
let p = null
let life = null
let busy = null
let removing = false

function log(line) {
  if (out) out.appendLine('[' + new Date().toLocaleTimeString() + '] ' + line)
}

function serial(fn) {
  const next = (busy || Promise.resolve()).then(fn, fn)
  busy = next.catch(() => {})
  return next
}

const SAY = {
  notWindows: 'Awaydesk is for Windows and macOS only for now. On this computer it does nothing.',
  notSetUp: 'Awaydesk isn\'t set up on this PC yet.',
  setUpButton: 'Set up',
  started: 'The Awaydesk Hub is running.',
  alreadyRunning: 'The Awaydesk Hub is already running.',
  repaired: 'Awaydesk found a changed file in its copy of the Hub, so it copied the Hub again and started it.',
  stopped: 'Stopped the Awaydesk Hub, so your devices can\'t reach this PC for now. It starts again the next time VS Code starts, or with Awaydesk: Start.',
  notRunning: 'The Awaydesk Hub isn\'t running.',
  disabledStop: 'Awaydesk is disabled, so the Awaydesk Hub isn\'t running. Turn it on again from Remote access.',
  disabledStopped: 'Stopped the Awaydesk Hub. Awaydesk is disabled, so it stays stopped until you turn it on again from Remote access.',
  didNotStart: 'The Awaydesk Hub did not start. Its log may say why.',
  updateFailed: 'Awaydesk could not start the Hub of its new version, so the earlier one runs again. Its log may say why.',
  otherHub: (folder) => 'Another Hub is already running on this PC, from ' + folder + ', so Awaydesk has left it alone.',
  portTaken: (port) => 'Another program on this PC is using port ' + port + ', which the Awaydesk Hub needs, so Awaydesk can\'t start its Hub.',
  replaceTitle: 'Replace the other Hub with Awaydesk\'s?',
  replaceDetail: (folder) => 'Awaydesk stops the Hub running from ' + folder + ', takes it out of ' + startingAt() + ', and runs its own Hub in its place. Your devices and settings stay.',
  replaced: 'Awaydesk replaced the other Hub. Its own Hub is running now.',
  replaceFailed: 'Awaydesk could not replace the other Hub.',
  nothingToRemove: 'Awaydesk isn\'t set up on this PC, so there is nothing to remove.',
  removeTitle: 'Remove Awaydesk from this PC?',
  removeDetail: (data) => 'This stops the Hub, turns Remote access off, takes its hooks out of Claude Code\'s settings, stops it ' + startingAt() + ' and deletes its copy. ' +
    'Your devices and settings are in ' + data + ': delete them too, or keep them for a later setup?',
  removeAll: 'Remove everything',
  removeKeep: 'Remove, keep devices and settings',
  removed: 'Awaydesk is removed from this PC.',
  keptData: (data) => 'Your devices and settings are still in ' + data + '.',
  removedPartly: 'Awaydesk removed what it could, but not everything:',
  switcherOld: 'Remote access is set up from Switcher for Claude Code, and this version is too old. Update it to continue.',
  noSwitcher: 'Remote access is set up from Switcher for Claude Code, which is turned off or not installed here. Turn it on or install it to continue.',
  updating: 'Updating Switcher for Claude Code...',
  switcherUpdated: 'Switcher for Claude Code is updated. Restart the extensions, or reload the window, to continue.',
  switcherNotUpdated: 'Switcher for Claude Code could not be updated. Update it from the Extensions view, then try again.',
  newDevice: (name) => 'A new device can now reach this PC: ' + name + '. If this wasn\'t you, remove it in Remote access.',
  newCode: 'A code to connect a new device was made on this PC. If this wasn\'t you, open Remote access.',
  openRemote: 'Open Remote access',
}

function announce(what) {
  const text = what.kind === 'device' ? SAY.newDevice(what.name || 'a device') : SAY.newCode
  vscode.window.showWarningMessage(text, SAY.openRemote).then((b) => { if (b === SAY.openRemote) return pair() }, () => {})
}

function failed(r, what) {
  if (r.step === 'copy') return vscode.window.showErrorMessage('Awaydesk could not ' + what + ': ' + r.text)
  if (r.step === 'hooks') return vscode.window.showErrorMessage('Awaydesk could not add its hooks to Claude Code\'s settings: ' + r.text)
  if (r.step === 'sign-in') return vscode.window.showErrorMessage((platform === 'darwin' ? 'Awaydesk could not set the Hub to start when you log in: ' : 'Awaydesk could not turn on start with Windows: ') + r.text)
  return vscode.window.showErrorMessage(SAY.didNotStart, 'Open log').then((b) => { if (b === 'Open log') return openLog() })
}

async function setUp() {
  return pair()
}

function hubForRemote() {
  const path = require('path')
  return {
    record: () => life.record(),
    accessSetUp: () => require('fs').existsSync(path.join(p.data, 'pipe', 'config.json')),
    pipe: (action, extra) => hub.pipe(p, action, 30000, extra),
    running: async () => !!(await hub.status(p)),
    certSetup: (onLine) => hub.runLines(p, p.version, 'pipe/setup.js', ['setup', '--service', '--json'], onLine),
    setUpPc: () => life.setup(),
    turnOn: (opt) => life.turnOn(opt),
    disable: (opt) => life.disable(opt),
    start: () => life.ensure(),
  }
}

let switcherKind = 'fine'
let promptShown = false
let lastPrompt = Promise.resolve()

const switcherInstalled = () => !!(vscode.extensions && vscode.extensions.getExtension && vscode.extensions.getExtension(contract.EXTENSIONS.switcher))

const MIN_SWITCHER_MAC = '1.7.0'

function olderVersion(a, b) {
  const parse = (v) => (/^(\d+)\.(\d+)\.(\d+)/.exec(String(v || '')) || []).slice(1).map(Number)
  const x = parse(a)
  const y = parse(b)
  if (x.length !== 3 || y.length !== 3) return false
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i]
  return false
}

function switcherTooOldHere() {
  if (platform !== 'darwin') return false
  const e = vscode.extensions && vscode.extensions.getExtension && vscode.extensions.getExtension(contract.EXTENSIONS.switcher)
  return !!(e && e.packageJSON && olderVersion(e.packageJSON.version, MIN_SWITCHER_MAC))
}

function setSwitcher(kind) {
  if (kind === switcherKind) return
  switcherKind = kind
  syncItem()
}

async function askUpdate() {
  const b = await vscode.window.showInformationMessage(SAY.switcherOld, UPDATE)
  if (b !== UPDATE) return
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: SAY.updating }, () => vscode.commands.executeCommand('workbench.extensions.installExtension', contract.EXTENSIONS.switcher))
    log('switcher: updated')
    vscode.window.showInformationMessage(SAY.switcherUpdated)
  } catch (e) {
    log('switcher: update failed: ' + ((e && e.message) || e))
    vscode.window.showWarningMessage(SAY.switcherNotUpdated)
  }
}

async function askOff() {
  const b = await vscode.window.showInformationMessage(SAY.noSwitcher, SHOW)
  if (b !== SHOW) return
  try { await vscode.commands.executeCommand('extension.open', contract.EXTENSIONS.switcher) } catch (e) { log('switcher: could not show it: ' + ((e && e.message) || e)) }
}

function switcherGone(prompted) {
  const kind = switcherInstalled() ? 'old' : 'off'
  setSwitcher(kind)
  if (promptShown) return lastPrompt
  if (!prompted) {
    if (ctx.globalState.get(TOLD_SWITCHER)) return lastPrompt
    void ctx.globalState.update(TOLD_SWITCHER, true)
  }
  promptShown = true
  lastPrompt = (kind === 'old' ? askUpdate() : askOff()).catch((e) => log('switcher: message: ' + ((e && e.message) || e))).then(() => { promptShown = false })
  return lastPrompt
}

async function openPopup(reason) {
  if (switcherTooOldHere()) { void switcherGone((reason || 'command') !== 'installed'); return { missing: true, kind: 'old' } }
  const r = await remote.openPopup(vscode, reason || 'command')
  if (r.missing) { r.kind = switcherInstalled() ? 'old' : 'off'; void switcherGone((reason || 'command') !== 'installed') }
  else {
    setSwitcher('fine')
    if (r.failed) log('remote: open: ' + r.failed)
  }
  return r
}

async function pair() {
  const r = await openPopup('command')
  return { result: r.missing ? (r.kind === 'old' ? 'too-old' : 'no-switcher') : 'opened' }
}

function isDisabled() {
  const rec = life && life.record()
  return !!(rec && rec.setUp && rec.disabled)
}

function ensure(user) {
  return serial(async () => {
    const r = await life.ensure()
    log('start: ' + JSON.stringify(r))
    if (r.result === 'not-set-up' || r.result === 'other' || r.result === 'disabled') return r
    if (r.result === 'failed') { failed(r, 'start its Hub'); return r }
    if (r.result === 'update-failed') {
      vscode.window.showErrorMessage(SAY.updateFailed, 'Open log').then((b) => { if (b === 'Open log') return openLog() })
      return r
    }
    if (r.result === 'updated') log('Updated the Hub from ' + r.from + ' to ' + p.version + '; removed the older copies: ' + (r.gone.join(', ') || 'none') + '.')
    if (r.repaired) vscode.window.showWarningMessage(SAY.repaired)
    if (user) vscode.window.showInformationMessage(r.result === 'running' || r.result === 'older' ? SAY.alreadyRunning : SAY.started)
    return r
  })
}

async function start() {
  const r = await ensure(true)
  if (r.result === 'not-set-up') {
    const b = await vscode.window.showInformationMessage(SAY.notSetUp, SAY.setUpButton)
    if (b === SAY.setUpButton) await pair()
    return r
  }
  if (r.result === 'disabled') {
    if (r.unfinished && controller) void controller.finish()
    const o = await pair()
    return Object.assign({ popup: o.result }, r)
  }
  return r.result === 'other' ? notOurs(r.probe, 'start') : r
}

async function notOurs(pr, when) {
  log('not ours (' + when + '): ' + JSON.stringify({ state: pr.state, folder: pr.folder || null }))
  if (pr.state !== 'other-hub') {
    vscode.window.showWarningMessage(SAY.portTaken(p.port))
    return { result: 'other', probe: pr }
  }
  const b = await vscode.window.showWarningMessage(SAY.otherHub(pr.folder), 'Replace it')
  if (b !== 'Replace it') return { result: 'other', probe: pr }
  const sure = await vscode.window.showWarningMessage(SAY.replaceTitle, { modal: true, detail: SAY.replaceDetail(pr.folder) }, 'Replace it')
  if (sure !== 'Replace it') return { result: 'other', probe: pr, declined: true }
  const r = await serial(() => life.replace())
  log('replace: ' + JSON.stringify(r))
  if (r.result === 'cannot') { vscode.window.showWarningMessage(SAY.portTaken(p.port)); return r }
  if (r.result === 'failed') { vscode.window.showErrorMessage(SAY.replaceFailed + ' ' + r.text); return r }
  const next = await ensure(false)
  if (next && next.result === 'other') { vscode.window.showWarningMessage(SAY.portTaken(p.port)); return next }
  if (['started', 'running', 'updated'].includes(next.result)) vscode.window.showInformationMessage(SAY.replaced)
  return Object.assign({ replaced: r }, next)
}

async function stop() {
  const r = await serial(async () => {
    const x = await life.stopNow()
    log('stop: ' + JSON.stringify(x))
    const off = isDisabled()
    if (x.result === 'not-set-up') vscode.window.showInformationMessage(SAY.notSetUp)
    else if (x.result === 'not-running') vscode.window.showInformationMessage(off ? SAY.disabledStop : SAY.notRunning)
    else if (x.result === 'failed') vscode.window.showErrorMessage(x.text)
    else if (x.result === 'stopped') vscode.window.showInformationMessage(off ? SAY.disabledStopped : SAY.stopped)
    return x
  })
  return r.result === 'other' ? notOurs(r.probe, 'stop') : r
}

async function openLog() {
  const path = require('path')
  const file = path.join(p.data, 'hub.log')
  try {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file))
    await vscode.window.showTextDocument(doc, { preview: true })
  } catch {
    vscode.window.showInformationMessage('The Hub has not written a log yet (' + file + ').')
  }
}

async function showStatus() {
  const view = await look()
  out.appendLine('')
  out.appendLine('Awaydesk status, ' + new Date().toLocaleString() + ':')
  for (const l of summary.lines(Object.assign({ platform }, view))) out.appendLine('  ' + l)
  out.show(true)
  return view
}

async function removeEverything() {
  if (!life.isSetUp() && !require('fs').existsSync(p.root)) {
    vscode.window.showInformationMessage(SAY.nothingToRemove)
    return { result: 'nothing' }
  }
  const b = await vscode.window.showWarningMessage(SAY.removeTitle, { modal: true, detail: SAY.removeDetail(p.data) }, SAY.removeAll, SAY.removeKeep)
  if (b !== SAY.removeAll && b !== SAY.removeKeep) return { result: 'cancelled' }
  const keepData = b === SAY.removeKeep
  const r = await serial(() => vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Removing Awaydesk...' },
    () => { removing = true; return life.locked(() => removeAll(p, { keepData })).then((x) => x.value).finally(() => { removing = false }) }))
  log('remove: ' + JSON.stringify({ result: r.result, code: r.code, ran: r.ran, rootGone: r.rootGone, steps: r.steps }))
  if (r.result === 'done' || r.result === 'nothing') vscode.window.showInformationMessage(SAY.removed + (keepData ? ' ' + SAY.keptData(p.data) : ''))
  else {
    const bad = r.steps.filter((s) => s.ok === false && s.text).map((s) => s.text)
    if (!r.rootGone) bad.push('Its folder ' + p.root + ' could not be deleted completely.')
    if (r.result === 'no-hub') bad.push('Its copy of the Hub was missing, so the Hub\'s own clean-up could not run.')
    vscode.window.showWarningMessage(SAY.removedPartly + ' ' + bad.join(' '))
  }
  return Object.assign({ keepData }, r)
}

const REFRESH_MS = 30000
let refreshMs = REFRESH_MS
let item = null
let lastState = null
let timer = null
let refreshes = 0
let recordFolder = null

async function look() {
  const record = life.record()
  const probe = await hub.probe(p)
  if (controller) { try { lastState = controller.state(); syncItem() } catch (e) { log('status bar: ' + e.message) } }
  return { setUp: !!(record && record.setUp), record, probe, state: lastState, port: p.port, data: p.data, version: p.version, switcher: switcherKind, hooksNote: controller ? controller.hooksNote() : null }
}

function syncItem() {
  if (!item) return
  const b = summary.bar({ state: lastState, setUp: !!(life && life.isSetUp()), switcher: switcherKind })
  if (!b) { item.hide(); return }
  item.text = b.text
  item.tooltip = b.tooltip
  item.command = b.command
  item.show()
}

async function refresh() {
  if (!item) return
  refreshes++
  if (!removing) { try { (recordFolder = recordFolder || editors.recorder(p.root, ctx.extensionPath))() } catch {  } }
  try {
    if (controller) lastState = controller.state()
    syncItem()
  } catch (e) { log('status bar: ' + e.message) }
}

function statusBar(context) {
  item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  item.name = 'Awaydesk'
  item.command = 'awaydesk.pair'
  item.hide()
  context.subscriptions.push(item)
  const tick = () => { if (vscode.window.state.focused) refresh() }
  timer = setInterval(tick, refreshMs)
  context.subscriptions.push({ dispose() { clearInterval(timer) } })
  context.subscriptions.push(vscode.window.onDidChangeWindowState((s) => { if (s.focused) refresh() }))
}

function activate(context) {
  ctx = context
  out = vscode.window.createOutputChannel('Awaydesk')
  context.subscriptions.push(out)
  const ver = context.extension && context.extension.packageJSON ? context.extension.packageJSON.version : require('./package.json').version
  const toController = (req) => controller.answer(req)
  const rem = { side: 'awaydesk', version: ver, fields: () => ({ platform: systemName() }), ops: { state: toController, watch: toController, act: toController } }
  require('./lib/remote-access').register(vscode, context, rem)
  const makeController = (engine) => {
    controller = remote.createRemote(Object.assign({
      engine, version: ver, platform: systemName(), store: context.globalState, log,
      push: async (state) => {
        lastState = state
        syncItem()
        try {
          await vscode.commands.executeCommand(contract.COMMANDS.switcher, contract.request('changed', { state }))
          setSwitcher(switcherTooOldHere() ? 'old' : 'fine')
        } catch (e) {
          if (contract.isNotFound(e)) setSwitcher(switcherInstalled() ? 'old' : 'off')
          throw e
        }
      },
      openDetails,
      focused: () => !!(vscode.window.state && vscode.window.state.focused),
      progressFile: engine ? p.lock + '.progress.json' : null,
      seenDir: engine ? require('path').join(p.data, 'awaydesk', 'seen-devices') : null,
      watchDir: engine ? require('path').join(p.data, 'awaydesk', 'watching') : null,
      announce,
    }, remoteMs || {}))
    context.subscriptions.push({ dispose: () => controller.dispose() })
    if (engine && vscode.window.onDidChangeWindowState) context.subscriptions.push(vscode.window.onDidChangeWindowState((s) => { if (s.focused) controller.poke() }))
  }
  if (!SYSTEMS.includes(platform)) makeController(null)
  const ids = {
    setUp,
    showStatus,
    start,
    stop,
    pair,
    openLog,
    removeEverything,
  }
  if (!SYSTEMS.includes(platform)) {
    for (const id of Object.keys(ids)) context.subscriptions.push(vscode.commands.registerCommand('awaydesk.' + id, () => vscode.window.showInformationMessage(SAY.notWindows)))
    if (!context.globalState.get(TOLD_NOT_WINDOWS)) {
      ready = context.globalState.update(TOLD_NOT_WINDOWS, true).then(() => { vscode.window.showInformationMessage(SAY.notWindows) })
    } else ready = Promise.resolve()
    return
  }
  const version = context.extension && context.extension.packageJSON ? context.extension.packageJSON.version : require('./package.json').version
  p = places({ version, extensionPath: context.extensionPath, platform })
  try { require('fs').unlinkSync(p.marker) } catch {  }
  life = createLife(p)
  makeController(hubForRemote())
  for (const [id, fn] of Object.entries(ids)) {
    context.subscriptions.push(vscode.commands.registerCommand('awaydesk.' + id, async (...a) => {
      try { return await fn(...a) } finally { refresh() }
    }))
  }
  statusBar(context)
  ready = (async () => {
    let r
    if (!life.isSetUp()) r = { result: 'not-set-up' }
    else {
      r = await ensure(false)
      if (r && r.result === 'other') r = await notOurs(r.probe, 'activation')
      else if (r && r.result === 'disabled' && r.unfinished) { const f = await controller.finish(); if (f) r = Object.assign({}, r, { finished: f.disabled ? f.disabled.finished : null }) }
    }
    await refresh()
    openedOnInstall = openOnInstall()
    return r
  })().catch((e) => { log('start-up work failed: ' + (e && e.stack ? e.stack : e)) })
}

let openedOnInstall = Promise.resolve(null)

async function openOnInstall() {
  try {
    if (ctx.globalState.get(OPENED_ON_INSTALL) || life.isSetUp()) return null
    const r = await openPopup('installed')
    if (r.opened) await ctx.globalState.update(OPENED_ON_INSTALL, true)
    return r
  } catch (e) { log('remote: open on install: ' + ((e && e.message) || e)); return null }
}

async function openDetails(file) {
  const uri = vscode.Uri.file(file)
  try {
    await vscode.commands.executeCommand('markdown.showPreview', uri)
    return 'preview'
  } catch {
    const doc = await vscode.workspace.openTextDocument(uri)
    await vscode.window.showTextDocument(doc, { preview: true })
    return 'text'
  }
}

function deactivate() {
  if (timer) clearInterval(timer)
  timer = null
}

module.exports = {
  activate,
  deactivate,
  SAY,
  _test: {
    setPlatform: (x) => { platform = x },
    setRefreshMs: (ms) => { refreshMs = ms },
    setRemoteMs: (x) => { remoteMs = x },
    controller: () => controller,
    refreshMs: () => refreshMs,
    refreshes: () => refreshes,
    item: () => item,
    ready: () => ready,
    openedOnInstall: () => openedOnInstall,
    prompt: () => lastPrompt,
    switcherKind: () => switcherKind,
    idle: () => busy || Promise.resolve(),
    life: () => life,
    places: () => p,
  },
}
