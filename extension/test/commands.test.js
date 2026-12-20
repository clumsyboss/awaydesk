const w = require('./world')
const fs = require('fs')
const path = require('path')
const fake = require('./fake-vscode')
const summary = require('../lib/summary')
const contract = require('../lib/remote-contract')
const pkg = require('../package.json')
const { check } = w

const SWITCHER = contract.EXTENSIONS.switcher
const lastOut = () => { const o = fake.outputs[fake.outputs.length - 1]; return o ? o.lines.join('\n') : '' }
const OPENED = 'awaydesk.openedOnInstall'
const TOLD = 'awaydesk.toldSwitcher'
const win = fake.vscode.window

function switcherStub(opened) {
  const asked = []
  const d = fake.vscode.commands.registerCommand(contract.COMMANDS.switcher, async (req) => {
    asked.push(req)
    if (req && req.op === 'open') return { v: 1, opened: typeof opened === 'function' ? opened() : opened }
    return { v: 1, ok: true }
  })
  return { asked, opens: () => asked.filter((r) => r.op === 'open'), remove: () => d.dispose() }
}

function holdMessages(re) {
  const orig = win.showInformationMessage
  const held = []
  const ends = []
  win.showInformationMessage = (m, ...r) => { if (re.test(m)) { held.push(m); return new Promise((res) => ends.push(res)) } return orig(m, ...r) }
  return { held, release: () => { win.showInformationMessage = orig; for (const e of ends) e(undefined) } }
}

async function main() {
  console.log('-- the manifest --')
  check('publisher clumsyboss, name awaydesk, display name and version as decided', pkg.publisher === 'clumsyboss' && pkg.name === 'awaydesk' &&
    pkg.displayName === 'Awaydesk: Remote AI Hub' && pkg.version === '0.3.0')
  check('runs on the Windows side (extensionKind ui) and starts with onStartupFinished', JSON.stringify(pkg.extensionKind) === '["ui"]' &&
    JSON.stringify(pkg.activationEvents) === '["onStartupFinished"]' && pkg.main === './extension.js')
  const ids = pkg.contributes.commands.map((c) => c.command)
  check('the commands: Remote access, Set up, Show status, Start, Stop, Open log, Remove everything; Start with Windows is gone', ['awaydesk.pair', 'awaydesk.setUp', 'awaydesk.showStatus', 'awaydesk.start', 'awaydesk.stop',
    'awaydesk.openLog', 'awaydesk.removeEverything'].every((id) => ids.includes(id)) && !ids.some((id) => /startWithWindows/.test(id)) &&
    pkg.contributes.commands.every((c) => c.category === 'Awaydesk'))
  const palette = pkg.contributes.menus.commandPalette
  check('awaydesk.pair is titled Remote access, the hidden command stays out of the palette, and there is no probe', pkg.contributes.commands.find((c) => c.command === 'awaydesk.pair').title === 'Remote access' &&
    palette.some((m) => m.command === 'awaydesk.remoteAccess' && m.when === 'false') && !pkg.contributes.commands.some((c) => /probe/i.test(c.command)))
  check('the store line, the keywords (no phone alone) and the public repository', pkg.description === 'Use your Claude Code chats on your PC from your phone, tablet or laptop. Windows and macOS, free, no sign-up. Not affiliated with Anthropic.' &&
    !pkg.keywords.includes('phone') && pkg.keywords.includes('remote access') && /\/awaydesk\.git$/.test(pkg.repository.url) && pkg.extensionDependencies.includes(SWITCHER))

  console.log('-- first start of a new install, no Switcher to answer --')
  const w1 = fake.window({ before: (ext) => ext._test.setRefreshMs(100) })
  await w1.ready
  await w1.ext._test.openedOnInstall()
  await w1.ext._test.prompt()
  const SAY = w1.ext.SAY
  const item = w1.ext._test.item()
  check('every command in the manifest is registered', ids.every((id) => typeof fake.commands[id] === 'function'), ids.filter((id) => !fake.commands[id]).join())
  check('the first start says once that the Switcher is turned off or not installed (not "too old"), and the open is not marked done', fake.said(/^Remote access is set up from Switcher for Claude Code, which is turned off or not installed here\./).length === 1 &&
    fake.said(/too old/).length === 0 && !fake.shared.get(OPENED) && fake.shared.get(TOLD) === true && w1.ext._test.switcherKind() === 'off', JSON.stringify(fake.messages))
  check('the status bar item shows, because Remote access needs the person, and a click opens the pop-up', item.shown && item.text === '$(warning) Remote access: needs the Switcher' && item.command === 'awaydesk.pair' && /turned off or not installed/.test(item.tooltip))
  fake.clear()
  const r0 = await fake.commands['awaydesk.pair']()
  await w1.ext._test.prompt()
  check('Remote access with no Switcher: the same plain message again, for a command the person ran', r0.result === 'no-switcher' && fake.messages.length === 1 && fake.messages[0].text === SAY.noSwitcher && fake.messages[0].buttons.join() === 'Show Switcher', JSON.stringify(fake.messages))
  fake.clear()
  const hold = holdMessages(/Remote access is set up from Switcher/)
  await fake.commands['awaydesk.pair']()
  await fake.commands['awaydesk.setUp']()
  check('while one such message is still on screen, another command adds no second one', hold.held.length === 1 && fake.messages.length === 0, String(hold.held.length))
  hold.release()
  check('"Set up" does the same as Remote access: it asks for the pop-up', (await fake.commands['awaydesk.setUp']()).result === 'no-switcher')
  await w1.ext._test.prompt()

  console.log('-- not set up: Show status and the commands answer --')
  fake.clear()
  await fake.commands['awaydesk.showStatus']()
  check('Show status says it is not set up (once) and the Hub is not running', /Not set up yet: Awaydesk: Remote access sets it up\./.test(lastOut()) && lastOut().split('Remote access sets it up').length === 2 && /The Hub: not running\./.test(lastOut()) &&
    fake.outputs[fake.outputs.length - 1].shown > 0, lastOut())
  fake.clear()
  await fake.commands['awaydesk.stop']()
  check('Stop before setup says it is not set up and does nothing', fake.said(/isn't set up on this PC yet/).length === 1 && !fs.existsSync(w.ROOT))

  console.log('-- no awaited question inside the queue --')
  const stuck = holdMessages(/isn't set up on this PC yet/)
  fake.clear()
  const startP = fake.commands['awaydesk.start']()
  await w.sleep(100)
  const done = await Promise.race([fake.commands['awaydesk.stop']().then(() => 'stop answered'), w.sleep(5000).then(() => 'blocked')])
  check('Start asks "Set up?" outside the queue: with that question unanswered, Stop still answers', stuck.held.length >= 1 && done === 'stop answered', done + ' ' + stuck.held.length)
  stuck.release()
  void startP

  console.log('-- an old Switcher (installed, without the hidden command) --')
  fake.install({ id: SWITCHER, packageJSON: { version: '1.5.4' }, activate: async () => {} })
  fake.clear()
  const installs = []
  let installFails = false
  const inst = fake.vscode.commands.registerCommand('workbench.extensions.installExtension', async (id) => { installs.push(id); if (installFails) throw new Error('offline') })
  fake.answer(/too old/, 'Update the Switcher')
  const r1 = await fake.commands['awaydesk.pair']()
  await w1.ext._test.prompt()
  const old = fake.said(/too old/)
  check('Remote access with the Switcher 1.5.4: "too old", with the Update button', r1.result === 'too-old' && old.length === 1 &&
    old[0].text === 'Remote access is set up from Switcher for Claude Code, and this version is too old. Update it to continue.' && old[0].buttons.join() === 'Update the Switcher', JSON.stringify(fake.messages))
  check('the button updates the Switcher through the editor, then says to restart the extensions', installs.join() === SWITCHER && fake.said(/is updated\. Restart the extensions, or reload the window, to continue\./).length === 1 &&
    fake.messages.some((m) => m.kind === 'progress'), JSON.stringify(fake.messages))
  check('the status bar item says the Switcher is too old', item.shown && /newer Switcher/.test(item.tooltip) && item.command === 'awaydesk.pair')
  fake.clear()
  installFails = true
  fake.answer(/too old/, 'Update the Switcher')
  await fake.commands['awaydesk.pair']()
  await w1.ext._test.prompt()
  check('an update that fails says so, and where to update it instead', fake.said(/could not be updated\. Update it from the Extensions view, then try again\./).length === 1)
  inst.dispose()

  console.log('-- a second start: the first-time message is not said again --')
  w1.close()
  fake.clear()
  const w1b = fake.window()
  await w1b.ready
  await w1b.ext._test.openedOnInstall()
  await w1b.ext._test.prompt()
  check('Awaydesk\'s own first look says it once ever; the status bar item still shows', fake.messages.length === 0 && !fake.shared.get(OPENED) && w1b.ext._test.item().shown)
  w1b.close()

  console.log('-- the pop-up after a store install: marked done only after the Switcher said it opened --')
  fake.uninstall(SWITCHER)
  const sw1 = switcherStub(false)
  fake.clear()
  const w2 = fake.window()
  await w2.ready
  await w2.ext._test.openedOnInstall()
  check('asked with the reason installed; the Switcher did not open it, so nothing is marked', sw1.opens().length === 1 && JSON.stringify(sw1.opens()[0]) === JSON.stringify({ reason: 'installed', v: 1, op: 'open' }) && !fake.shared.get(OPENED) && fake.messages.length === 0, JSON.stringify(sw1.asked))
  w2.close()
  sw1.remove()
  const sw2 = switcherStub(true)
  const w3 = fake.window()
  await w3.ready
  await w3.ext._test.openedOnInstall()
  check('the next start asks again, the Switcher opens it, and it is marked done', sw2.opens().length === 1 && sw2.opens()[0].reason === 'installed' && fake.shared.get(OPENED) === true)
  w3.close()
  const w4 = fake.window()
  await w4.ready
  await w4.ext._test.openedOnInstall()
  check('later starts do not ask again', sw2.opens().length === 1)
  check('the status bar item is hidden: nothing needs the person', !w4.ext._test.item().shown && w4.ext._test.switcherKind() === 'fine')
  w4.close()

  console.log('-- set up (the engine), Show status, Open log --')
  const w5 = fake.window({ before: (ext) => ext._test.setRefreshMs(100) })
  await w5.ready
  const sr = await fake.setUpPc()
  check('the PC is set up by the engine, and the pop-up is not asked to open by it', sr.result === 'done' && sw2.opens().length === 1)
  await fake.commands['awaydesk.showStatus']()
  const s = lastOut()
  check('Show status: the Hub running, its version, folder, Node, data folder, ports', /The Hub: running, version 0\.3\.0, since .*, process \d+\./.test(s) && s.includes('Its folder: ' + path.join(w.ROOT, '0.1.0', 'hub')) &&
    s.includes('Node: v') && s.includes('Data folder: ' + w.DATA) && s.includes('Ports: ' + w.PORT + ' on this PC, ' + w.PROXY + ' for HTTPS through Tailscale.'), s)
  check('Show status: Claude Code, hooks, start with Windows, and Remote access not set up yet (no "phone")', /Claude Code: not found\. .+/.test(s) && /Hooks in Claude Code's settings: yes/.test(s) &&
    (w.MAC ? /Starts when you log in to this Mac: yes\./ : /Starts with Windows: yes\./).test(s) && /Remote access: not set up yet\./.test(s) && /Awaydesk is set up: the copy in use is version 0\.1\.0/.test(s) && !/phone/i.test(s))
  check('nothing secret in what Show status writes', !s.includes(w.secret()))
  await w5.ext._test.controller().poke()
  const bi = w5.ext._test.item()
  check('set up but Remote access not finished: the item shows (the controller calls a Hub without Remote access files not running), and a click opens the pop-up', bi.shown && bi.command === 'awaydesk.pair' && /Click to open Remote access./.test(bi.tooltip), bi.tooltip)
  await fake.commands['awaydesk.openLog']()
  check('Open log opens the Hub\'s log from the data folder', fake.opened[fake.opened.length - 1] === path.join(w.DATA, 'hub.log'))
  fake.setFocus(false)
  await w.sleep(150)
  const ticks = w5.ext._test.refreshes()
  await w.sleep(500)
  check('the item is refreshed only while this window has the focus', w5.ext._test.refreshes() === ticks)
  fake.setFocus(true)
  await w.sleep(500)
  check('and again once it has it', w5.ext._test.refreshes() >= ticks + 3)

  console.log('-- Stop and Start --')
  fake.clear()
  await fake.commands['awaydesk.stop']()
  check('Stop says your devices can\'t reach this PC for now, and how it starts again', fake.said(/^Stopped the Awaydesk Hub, so your devices can't reach this PC for now\. It starts again the next time VS Code starts, or with Awaydesk: Start\.$/).length === 1 && !(await w.busy()))
  fake.clear()
  await fake.commands['awaydesk.start']()
  check('Start runs it again', fake.said(/^The Awaydesk Hub is running\.$/).length === 1 && (await w.busy()))

  console.log('-- Disable Awaydesk: every command says something plain, and nothing is left half on --')
  const off = await w5.ext._test.life().disable({ deleteRecord: false })
  check('(disabled: the Hub is stopped, start with Windows is off)', off.result === 'done' && !(await w.busy()) && !w.shortcut())
  await w5.ext._test.controller().poke()
  check('the status bar item is hidden while disabled', !w5.ext._test.item().shown)
  fake.clear()
  const before = sw2.opens().length
  const st = await fake.commands['awaydesk.start']()
  check('Start on a disabled PC starts nothing and opens the pop-up (at "Awaydesk is disabled")', st.result === 'disabled' && sw2.opens().length === before + 1 && sw2.opens()[before].reason === 'command' && !(await w.busy()) && fake.messages.length === 0, JSON.stringify(fake.messages))
  const su = await fake.commands['awaydesk.setUp']()
  check('Set up on a disabled PC opens the pop-up too, and sets nothing up', su.result === 'opened' && sw2.opens().length === before + 2 && !(await w.busy()) && !w.shortcut())
  fake.clear()
  const sp = await fake.commands['awaydesk.stop']()
  check('Stop on a disabled PC says it is disabled and how to turn it on', sp.result === 'not-running' && fake.said(/^Awaydesk is disabled, so the Awaydesk Hub isn't running\. Turn it on again from Remote access\.$/).length === 1)
  await fake.commands['awaydesk.showStatus']()
  check('Show status says it is disabled, with no hint to run Start', /^\s*Awaydesk is disabled\.\n\s*Awaydesk is set up: .*\n\s*Turn it on again from Remote access \(Awaydesk: Remote access\)\./m.test(lastOut()) && /The Hub: not running\.$/m.test(lastOut()), lastOut())
  await fake.commands['awaydesk.openLog']()
  check('Open log still opens the log', fake.opened[fake.opened.length - 1] === path.join(w.DATA, 'hub.log'))
  check('nothing was started, nothing is on', !(await w.busy()) && !w.shortcut())
  const w6 = fake.window()
  const r6 = await w6.ready
  check('a new window while disabled starts nothing', r6.result === 'disabled' && !(await w.busy()))
  w6.close()

  console.log('-- the details page --')
  const ctl = w5.ext._test.controller()
  const detailsFile = path.join(__dirname, '..', 'media', 'remote-access-details.md')
  check('the page is shipped in media', fs.existsSync(detailsFile) && /^# What Remote access is: the full details/.test(fs.readFileSync(detailsFile, 'utf8')))
  const textBefore = fake.opened.length
  const d1 = await ctl.answer(contract.request('act', { action: 'details', args: {} }))
  check('details without a Markdown preview shows the file as text, and answers accepted (even while disabled)', d1.accepted === true && fake.opened.length === textBefore + 1 && fake.opened[fake.opened.length - 1] === detailsFile, JSON.stringify(d1))
  const previews = []
  const pv = fake.vscode.commands.registerCommand('markdown.showPreview', async (uri) => { previews.push(uri.fsPath) })
  const d2 = await ctl.answer(contract.request('act', { action: 'details', args: {} }))
  check('with the preview it opens the preview and not the text', d2.accepted === true && previews.join() === detailsFile && fake.opened.length === textBefore + 1)
  pv.dispose()

  console.log('-- the status bar item\'s rule, for each state --')
  const st0 = (o) => Object.assign({ stage: 'ready', problem: null }, o)
  const shows = (o, extra) => summary.bar(Object.assign({ state: st0(o), setUp: true, switcher: 'fine' }, extra || {}))
  check('ready with nothing wrong, a setup running, another window at work, starting, not set up at all: hidden', shows({}) === null && shows({ stage: 'setup' }) === null && shows({ problem: { kind: 'elsewhere' } }) === null &&
    shows({ problem: { kind: 'notRunning', starting: true } }) === null && summary.bar({ state: st0({ stage: 'new' }), setUp: false, switcher: 'fine' }) === null && summary.bar({ state: null, setUp: false, switcher: 'fine' }) === null)
  check('disabled or being disabled: hidden, even with a problem or an old Switcher', shows({ stage: 'disabled', problem: { kind: 'service', text: 'x' } }, { switcher: 'old' }) === null && shows({ stage: 'disabling' }) === null)
  const kinds = [{ kind: 'unreachable' }, { kind: 'refused', retryAt: 1 }, { kind: 'notRunning' }, { kind: 'service', text: 'The clock is wrong.' }]
  check('each problem shows, and a click opens the pop-up', kinds.every((p) => { const b = shows({ problem: p }); return b && b.command === 'awaydesk.pair' && b.text.startsWith('$(warning) Remote access: ') }) &&
    /The clock is wrong\./.test(shows({ problem: kinds[3] }).tooltip))
  check('the item names the cause in a few words', kinds.map((p) => shows({ problem: p }).text.slice('$(warning) Remote access: '.length)).join('|') === 'can\'t connect|no slot today|not running|has a problem' &&
    shows({}, { switcher: 'old' }).text === '$(warning) Remote access: needs a Switcher update' && shows({}, { switcher: 'off' }).text === '$(warning) Remote access: needs the Switcher' &&
    summary.bar({ state: st0({ stage: 'new' }), setUp: true, switcher: 'fine' }).text === '$(warning) Remote access: setup not finished')
  console.log('-- "Show status" starts with the answer --')
  const fine = { setUp: true, record: { version: '0.3.0', hub: 'h' }, probe: { state: 'running', status: { hub: { version: '0.3.0', folder: 'f', node: 'n', nodeVersion: 'v', data: 'd', port: 1, proxyPort: 2, pid: 3, startedAt: 1 }, claude: { found: true, version: '2', source: 'standalone', path: 'p' }, hooks: { installed: true }, signIn: { on: true }, phone: { setUp: true, on: true, state: 'on' } } }, data: 'd', switcher: 'fine' }
  const first = (patch) => summary.lines(Object.assign({}, fine, patch))[0]
  check('everything fine: "Everything is working." first, the technical lines after', first({}) === 'Everything is working.' && summary.lines(fine).length > 5 && summary.answer(fine) === 'Everything is working.')
  check('each cause: "Needs attention: <reason>" first', first({ probe: { state: 'none' } }) === 'Needs attention: the Hub is not running.' && first({ switcher: 'old' }) === 'Needs attention: Remote access: needs a Switcher update. Remote access needs a newer Switcher for Claude Code.' &&
    first({ probe: { state: 'other' } }) === 'Needs attention: another program is using the Hub\'s port.' && /^Needs attention: Claude Code was not found/.test(first({ probe: { state: 'running', status: Object.assign({}, fine.probe.status, { claude: { found: false } }) } })) &&
    first({ probe: { state: 'running', status: Object.assign({}, fine.probe.status, { phone: { setUp: true, on: true, state: 'problem', problem: 'x' } }) } }) === 'Needs attention: Remote access: has a problem. x.')
  check('not set up, and disabled: said as they are', first({ setUp: false }) === 'Not set up yet: Awaydesk: Remote access sets it up.' && first({ record: { version: '1', hub: 'h', disabled: { finished: true } } }) === 'Awaydesk is disabled.' &&
    first({ record: { version: '1', hub: 'h', disabled: { finished: false } } }) === 'Needs attention: Disable Awaydesk did not finish; run it again.')
  check('a setup left unfinished shows; an old or missing Switcher shows even with nothing else wrong', /not finished setting up/.test(summary.bar({ state: st0({ stage: 'new' }), setUp: true, switcher: 'fine' }).tooltip) &&
    /newer Switcher/.test(shows({}, { switcher: 'old' }).tooltip) && /turned off or not installed/.test(shows({}, { switcher: 'off' }).tooltip))
  const words = [].concat(Object.values(summary.bar({ state: st0({ stage: 'new' }), setUp: true, switcher: 'fine' })), kinds.map((p) => shows({ problem: p }).tooltip), summary.DISABLED).join(' ')
  check('no "phone", no em dash in the item\'s words', !/phone|\u2014/i.test(words))

  w5.close()
  sw2.remove()
  await w.stopHub()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
