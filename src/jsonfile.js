const fs = require('fs')
const path = require('path')

function readJsonFile(file, fallback) {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch { return fallback }
  try { return JSON.parse(text) } catch {
    if (text.trim()) { try { fs.copyFileSync(file, file + '.bad') } catch {  } }
    return fallback
  }
}

function writeJsonFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp-' + process.pid
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
  fs.renameSync(tmp, file)
}

module.exports = { readJsonFile, writeJsonFile }
