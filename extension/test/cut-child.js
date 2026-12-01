const fs = require('fs')

const after = process.env.AWAYDESK_CUT_AFTER
let rest = ''
process.stdout.write = (chunk, enc, cb) => {
  const s = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
  fs.writeSync(1, s)
  rest += s
  const lines = rest.split('\n')
  rest = lines.pop()
  for (const l of lines) {
    let j = null
    try { j = JSON.parse(l) } catch { continue }
    if (j && j.step === after) process.exit(9)
  }
  if (typeof enc === 'function') enc()
  else if (typeof cb === 'function') cb()
  return true
}
