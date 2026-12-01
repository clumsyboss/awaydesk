const w = require('./world')
const fs = require('fs')
const path = require('path')
const fake = require('./fake-vscode')
const { check } = w

const hooksIn = () => { try { return fs.readFileSync(w.SETTINGS, 'utf8').includes('127.0.0.1:' + w.PORT + '/') } catch { return false } }

async function main() {
  console.log('-- not set up --')
  fs.mkdirSync(w.DATA, { recursive: true })
  fs.writeFileSync(path.join(w.DATA, 'someone else.txt'), 'a data folder Awaydesk did not make')
  const w1 = fake.window()
  await w1.ready
  fake.clear()
  const r0 = await fake.commands['awaydesk.removeEverything']()
  check('says there is nothing to remove, asks nothing, touches nothing', r0.result === 'nothing' && fake.said(/^Awaydesk isn't set up on this PC, so there is nothing to remove\.$/).length === 1 &&
    fake.messages.length === 1 && fs.existsSync(path.join(w.DATA, 'someone else.txt')))
  fs.rmSync(w.DATA, { recursive: true, force: true })

  console.log('-- set up, then Remove everything --')
  await fake.setUpPc()
  check('(set up and running)', !!(await w.hubStatus()) && hooksIn() && !!w.shortcut())
  fake.clear()
  const r1 = await fake.commands['awaydesk.removeEverything']()
  const d = fake.said(/^Remove Awaydesk from this PC\?$/)
  check('a dialog asks first, says what goes, and offers to keep the devices and settings', d.length === 1 && d[0].modal && d[0].kind === 'warn' &&
    d[0].buttons.join('|') === 'Remove everything|Remove, keep devices and settings' && d[0].detail.includes(w.DATA) && /takes its hooks out/.test(d[0].detail))
  check('cancelled: nothing changed', r1.result === 'cancelled' && !!(await w.hubStatus()) && hooksIn() && !!w.shortcut() && fs.existsSync(w.ROOT))

  fake.clear()
  fake.answer(/^Remove Awaydesk from this PC\?$/, 'Remove everything')
  const r2 = await fake.commands['awaydesk.removeEverything']()
  check('the Hub\'s remove.js ran with the carried Node, every step fine', r2.result === 'done' && r2.code === 0 && r2.ran.node === path.join(w.ROOT, '0.1.0', 'node', 'node.exe') &&
    r2.steps.map((s) => s.step).join() === 'phone-access,stop,sharing,https,hooks,data,sign-in,done' && r2.steps.every((s) => s.ok), JSON.stringify(r2).slice(0, 800))
  check('the Hub is stopped, the hooks are out, start with Windows is off', !(await w.busy()) && !hooksIn() && !w.shortcut() && fs.readdirSync(w.STARTUP).length === 0)
  check('the data folder and %LOCALAPPDATA%\\Awaydesk are gone', !fs.existsSync(w.DATA) && !fs.existsSync(w.ROOT))
  check('the user is told', fake.said(/^Awaydesk is removed from this PC\.$/).length === 1 && fake.said(/^Removing Awaydesk/).length === 1)
  await w.sleep(400)
  check('the status bar item does not offer Set up any more', !/Set up/.test(w1.ext._test.item().text))
  fake.clear()
  const w2 = fake.window()
  const rw = await w2.ready
  check('a start of VS Code after it does nothing and offers nothing', rw.result === 'not-set-up' && fake.messages.length === 0 && !fs.existsSync(w.ROOT))
  w2.close()

  console.log('-- set up, then remove keeping devices and settings --')
  await fake.setUpPc()
  const secret = w.secret()
  fake.clear()
  fake.answer(/^Remove Awaydesk from this PC\?$/, 'Remove, keep devices and settings')
  const r3 = await fake.commands['awaydesk.removeEverything']()
  check('everything else goes', r3.result === 'done' && r3.keepData && !(await w.busy()) && !hooksIn() && !w.shortcut() && !fs.existsSync(w.ROOT), JSON.stringify(r3).slice(0, 600))
  check('the data folder stays, with its secret', fs.existsSync(w.DATA) && w.secret() === secret && secret.length === 64)
  check('the user is told where it is', fake.said(new RegExp('^Awaydesk is removed from this PC\\. Your devices and settings are still in ' + w.DATA.replace(/[\\.()]/g, '\\$&') + '\\.$')).length === 1,
    JSON.stringify(fake.messages))
  await fake.setUpPc()
  check('a later setup uses the same data folder', w.secret() === secret && !!(await w.hubStatus()))
  fake.answer(/^Remove Awaydesk from this PC\?$/, 'Remove everything')
  await fake.commands['awaydesk.removeEverything']()
  w1.close()
  w.done()
}

main().catch((e) => { console.error(e); process.exit(1) })
