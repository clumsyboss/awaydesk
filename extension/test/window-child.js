require('./world')
const fake = require('./fake-vscode')

async function main() {
  const at = Number(process.argv[3]) || Date.now()
  while (Date.now() < at) await new Promise((r) => setTimeout(r, 5))
  const win = fake.window({ version: process.argv[2] })
  const r = await win.ready
  win.close()
  console.log('RESULT ' + JSON.stringify(Object.assign({ pid: process.pid, messages: fake.messages.map((m) => m.text) }, r)))
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
