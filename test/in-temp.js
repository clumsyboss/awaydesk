const fs = require('fs')
const os = require('os')
const path = require('path')

function real(p) {
  let rest = ''
  let cur = path.resolve(String(p))
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), rest)
    } catch {
      const up = path.dirname(cur)
      if (up === cur) return path.resolve(String(p))
      rest = path.join(path.basename(cur), rest)
      cur = up
    }
  }
}

const fold = (s) => (process.platform === 'win32' ? s.toLowerCase() : s)

function inside(child, parent) {
  const rel = path.relative(fold(real(parent)), fold(real(child)))
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

function inTemp(p) {
  return inside(p, os.tmpdir())
}

module.exports = { inside, inTemp, real }
