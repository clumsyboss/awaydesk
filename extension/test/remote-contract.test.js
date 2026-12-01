const w = require('./world')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const fake = require('./fake-vscode')
const pkg = require('../package.json')
const { check } = w

const CONTRACT_SHA256 = 'ffb6b1c20269d26ebea37c1671ab27259d56119a331b67bd33a49eceeffaff53'

async function main() {
  console.log('-- the contract file is the agreed one --')
  const file = path.join(__dirname, '..', 'lib', 'remote-contract.js')
  const sum = crypto.createHash('sha256').update(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).digest('hex')
  check('lib/remote-contract.js has the hash both suites agree on (the same file as in the Switcher)', sum === CONTRACT_SHA256, sum)
  const contract = require('../lib/remote-contract')
  check('contract 1, accepting 1 and later, with Awaydesk\'s own ids', contract.CONTRACT === 1 && contract.MIN_OTHER === 1 &&
    contract.COMMANDS.awaydesk === 'awaydesk.remoteAccess' && contract.EXTENSIONS.awaydesk === pkg.publisher + '.' + pkg.name)

  console.log('-- package.json --')
  const ids = pkg.contributes.commands.map((c) => c.command)
  const palette = (pkg.contributes.menus && pkg.contributes.menus.commandPalette) || []
  check('Awaydesk depends on the Switcher', JSON.stringify(pkg.extensionDependencies) === JSON.stringify([contract.EXTENSIONS.switcher]))
  check('the hidden command is contributed (calling it activates the extension), and no probe', ids.includes('awaydesk.remoteAccess') && !ids.some((id) => /probe/i.test(id)))
  check('the command is never in the Command Palette, and it is the only entry there', palette.length === 1 && palette[0].command === 'awaydesk.remoteAccess' && palette[0].when === 'false')
  check('the build keeps the dependency and the menus in the packed package.json', (() => {
    const m = require('../build').stagedManifest(pkg)
    return JSON.stringify(m.extensionDependencies) === JSON.stringify(pkg.extensionDependencies) && JSON.stringify(m.contributes) === JSON.stringify(pkg.contributes)
  })())

  console.log('-- the hidden command, in the extension on Windows --')
  fake.shared.clear()
  fake.clear()
  const win = fake.window({ version: '0.1.0' })
  await win.ready
  const ask = (req) => fake.vscode.commands.executeCommand('awaydesk.remoteAccess', req)
  const said = fake.messages.length
  const hello = await ask(contract.request('hello'))
  check('hello answers { v, min, version, platform }', JSON.stringify(hello) === '{"platform":"windows","v":1,"min":1,"version":"0.1.0"}', JSON.stringify(hello))
  const later = await ask(contract.request('act', { action: 'start' }))
  check('an act without args answers "bad request" (the controller answers state, watch and act now)', later.error && later.error.code === 'bad-request', JSON.stringify(later))
  const st = await ask(contract.request('state'))
  check('state answers { v, state } with no Hub set up: stage new', st.v === 1 && st.state && st.state.stage === 'new' && st.state.platform === 'windows', JSON.stringify(st).slice(0, 200))
  const odd = await ask({ v: 1, op: 'open' })
  check('an op of the Switcher\'s side or a made-up one answers "unknown op"', odd.error && odd.error.code === 'unknown-op' && (await ask({ v: 1, op: 'x' })).error.code === 'unknown-op')
  const bad = await ask()
  check('no request answers "bad request" without throwing', bad.error && bad.error.code === 'bad-request')
  check('answering shows nothing to the person', fake.messages.length === said)
  check('no probe is registered', !Object.keys(fake.commands).some((id) => /probe/i.test(id)) && !fake.outputs.some((o) => /probe/i.test(o.name)))
  win.close()
  check('closing the window takes the command away', !fake.commands['awaydesk.remoteAccess'])
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
