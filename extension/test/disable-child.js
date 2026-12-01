require('./world')
const { createLife } = require('../lib/life')
const { places } = require('../lib/places')

async function main() {
  const [version, what, step, state, tick] = process.argv.slice(2)
  const L = createLife(places({ version, extensionPath: process.env.AWAYDESK_TEST_BUNDLE }), { startWaitMs: 30000 })
  const onStep = (s) => { if (s.step === step && s.state === state) process.exit(9) }
  const r = what === 'turnOn' ? await L.turnOn({ onStep }) : await L.disable({ deleteRecord: tick === 'tick', onStep })
  console.log('RESULT ' + JSON.stringify(r))
  process.exit(0)
}

main().catch((e) => { console.error(e); process.exit(1) })
