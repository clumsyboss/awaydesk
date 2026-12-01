const w = require('./world')
const fs = require('fs')
const fake = require('./fake-vscode')
const pkg = require('../package.json')
const { check } = w

async function main() {
  for (const system of ['darwin', 'linux']) {
    console.log('-- ' + system + ' --')
    fake.shared.clear()
    fake.clear()
    const w1 = fake.window({ platform: system })
    await w1.ready
    check('says once that Awaydesk is for Windows only for now', fake.said(/^Awaydesk is for Windows only for now\. On this computer it does nothing\.$/).length === 1 &&
      fake.messages.length === 1)
    check('no status bar item, no setup offered', fake.bars.length === 0 && fake.said(/Set it up/).length === 0)
    w1.close()
    fake.clear()
    const w2 = fake.window({ platform: system })
    await w2.ready
    check('a second window says nothing', fake.messages.length === 0)
    const own = pkg.contributes.commands.filter((c) => !/^awaydesk\.remote/.test(c.command))
    for (const c of own) await fake.commands[c.command]()
    check('every command answers with the same sentence and does nothing', fake.said(/^Awaydesk is for Windows only for now/).length === own.length)
    const hello = await fake.vscode.commands.executeCommand('awaydesk.remoteAccess', { v: 1, op: 'hello' })
    check('the hidden command still answers hello, with platform "other"', hello && hello.v === 1 && hello.platform === 'other' && hello.version === '0.1.0', JSON.stringify(hello))
    check('nothing on the PC: no copy, no hooks, no Startup entry, no Hub, no data folder', !fs.existsSync(w.ROOT) && !fs.existsSync(w.SETTINGS) &&
      fs.readdirSync(w.STARTUP).length === 0 && !(await w.busy()) && !fs.existsSync(w.DATA))
    w2.close()
  }
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
