const w = require('./world')
const fs = require('fs')
const H = require('./disable-help')
const { check } = w

const V = '0.1.0'
const raw = () => { try { return fs.readFileSync(w.SETTINGS) } catch { return null } }
const show = (b) => (b === null ? 'missing' : JSON.stringify(b.toString('utf8')))
function notOurs(text) {
  const j = JSON.parse(String(text).replace(/^﻿/, ''))
  if (!j.hooks) return j
  for (const [ev, groups] of Object.entries(j.hooks)) {
    const left = groups.filter((g) => !JSON.stringify(g).includes('claude-hub/hooks'))
    if (left.length) j.hooks[ev] = left; else delete j.hooks[ev]
  }
  return j
}

const ODD = '﻿{\r\n\t"model":   "my-own",\r\n\t"env": {"A":"caf\\u00e9","B":"x\\/y"},\r\n\t"permissions": {"allow": ["Bash(ls)","Read"], "deny":[]},\r\n' +
  '\t"hooks": {\r\n\t\t"Stop": [{"hooks": [{"type": "command", "command": "echo mine"}]}],\r\n\t\t"PreToolUse": [{"matcher": "Bash", "hooks": [{"type":"command","command":"echo before"}]}]\r\n\t}\r\n}\r\n'
const CHANGED = '{\n  "model": "changed-while-off",\n  "hooks": {\n    "Stop": [ { "hooks": [ { "type": "command", "command": "echo another" } ] } ]\n  }\n}'

async function main() {
  H.ownSettings()
  const L = H.lifeOf(V)
  check('set up', (await L.setup()).result === 'done')
  check('Disable', (await L.disable()).result === 'done')

  console.log('-- other hooks, a byte order mark, CRLF, tabs, compact arrays, \\u escapes --')
  fs.writeFileSync(w.SETTINGS, ODD)
  const t1 = await L.turnOn()
  const on1 = raw().toString('utf8')
  check('Turn on: our hooks in', t1.result === 'done' && H.ourHooks(), JSON.stringify(t1))
  check('Turn on: everything else as it was (the same value without ours), the byte order mark and the line ends kept', JSON.stringify(notOurs(on1)) === JSON.stringify(notOurs(ODD)) && on1.startsWith('﻿{\r\n\t"model":   "my-own",') && !/[^\r]\n/.test(on1) && on1.includes('"caf\\u00e9"') && on1.includes('["Bash(ls)","Read"]'), show(raw()))
  const d1 = await L.disable()
  check('Disable: byte for byte the file it was', d1.result === 'done' && raw().equals(Buffer.from(ODD, 'utf8')), show(raw()))

  console.log('-- changed by something else while Awaydesk was off --')
  fs.writeFileSync(w.SETTINGS, CHANGED)
  const t2 = await L.turnOn()
  check('Turn on: our hooks in, the other program\'s change kept', t2.result === 'done' && H.ourHooks() && JSON.stringify(notOurs(raw())) === JSON.stringify(notOurs(CHANGED)), show(raw()))
  await L.disable()
  check('Disable: byte for byte the changed file', raw().equals(Buffer.from(CHANGED, 'utf8')), show(raw()))

  console.log('-- an empty file --')
  fs.writeFileSync(w.SETTINGS, '')
  const d3 = await L.disable()
  check('Disable while it is empty: left empty, not a failure', d3.result === 'done' && raw().length === 0, show(raw()) + JSON.stringify(d3))
  const t3 = await L.turnOn()
  check('Turn on with it empty: done and our hooks in (Turn on puts the hooks in, as setup does)', t3.result === 'done' && H.ourHooks(), show(raw()) + JSON.stringify(t3))
  fs.writeFileSync(w.SETTINGS, '')
  await L.disable()
  check('Disable again: still empty, not rewritten', raw().length === 0, show(raw()))

  console.log('-- a missing file --')
  fs.rmSync(w.SETTINGS, { force: true })
  await L.turnOn()
  fs.rmSync(w.SETTINGS, { force: true })
  const d4 = await L.disable()
  check('Disable with no settings file: done, and none is made', d4.result === 'done' && raw() === null, show(raw()) + JSON.stringify(d4))
  const d5 = await L.disable()
  check('and Disable again: still none', d5.result === 'done' && raw() === null)

  console.log('-- not valid JSON (left alone by Disable and by Turn on; checked in disable.test.js), once more with CRLF --')
  const BAD = '{\r\n  "model": "x",\r\n'
  fs.writeFileSync(w.SETTINGS, BAD)
  const t6 = await L.turnOn()
  const d6 = await L.disable()
  check('both say left alone; the file byte for byte as it was', t6.hooks === 'left-alone' && d6.steps.some((s) => s.step === 'hooks' && s.leftAlone) && raw().equals(Buffer.from(BAD)), show(raw()))

  await w.stopHub()
  w.done()
}

main().catch(async (e) => { console.error(e); try { await w.stopHub() } catch {  } process.exit(1) })
