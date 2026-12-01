const cp = require('child_process')
const fs = require('fs')
const path = require('path')

const FORGET_WAIT_MS = Number(process.env.CLAUDE_HUB_REMOVE_WAIT_MS) || 60000

function runForget(args, waitMs) {
  return new Promise((resolve) => {
    const child = cp.spawn(process.execPath, [path.join(__dirname, 'pipe', 'setup.js'), 'forget', ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    let out = ''
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { out += d })
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; try { child.kill() } catch {  } }, waitMs)
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, timedOut }) })
    child.on('error', () => { clearTimeout(timer); resolve({ code: -1, out, timedOut }) })
  })
}

const waitFor = async (fn, ms) => {
  const end = Date.now() + ms
  for (;;) { if (await fn()) return true; if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 250)) }
}

async function removeAll(o, say) {
  const { data, port, proxyPort } = o
  const steps = []
  const step = async (name, fn) => {
    let r
    try { r = await fn() } catch (e) { r = { ok: false, changed: false, text: 'Could not be done: ' + ((e && e.message) || e) } }
    const s = Object.assign({ step: name }, r)
    steps.push(s)
    say(s)
  }
  const autostart = require('./autostart')

  await step('phone-access', async () => {
    const pipeDir = path.join(data, 'pipe')
    if (!fs.existsSync(path.join(pipeDir, 'config.json'))) return { ok: true, changed: false, text: 'Remote access was not set up.' }
    const r = await runForget(o.keepData ? [] : ['--all'], o.forgetWaitMs || FORGET_WAIT_MS)
    const said = r.out.trim().split(/\r?\n/).filter(Boolean)
    if (r.code === 0) return { ok: true, changed: true, text: said.join(' ') || 'This PC was forgotten.' }
    return { ok: false, changed: false, text: (r.timedOut ? 'The Awaydesk (beta) service did not answer in time' : 'The Awaydesk (beta) service could not be asked to forget this PC') +
      ', so it was left to forget it by itself; the rest goes on.' + (said.length && !r.timedOut ? ' (' + said[said.length - 1] + ')' : '') }
  })

  await step('stop', async () => {
    let secret = null
    try { secret = fs.readFileSync(path.join(data, 'hook-secret'), 'utf8').trim() } catch {  }
    const pid = autostart.backgroundPid(data)
    if (pid) {
      const { cleanupLeftovers } = require('./sharing')
      const r = await autostart.stopBackground({ pid, port, secret, cleanup: () => cleanupLeftovers({ statePath: path.join(data, 'sharing.json') }) })
      return { ok: true, changed: true, text: r.clean ? 'Stopped the Hub.' : 'Ended the Hub (it did not stop by itself in time).' }
    }
    if (await autostart.portBusy(port)) {
      if (await autostart.askToStop(port, secret)) {
        const gone = await waitFor(async () => !(await autostart.portBusy(port)), 25000)
        return { ok: gone, changed: true, text: gone ? 'Stopped the Hub.' : 'Asked the Hub to stop, but it is still running.' }
      }
      return { ok: true, changed: false, text: 'Something else is using port ' + port + '; it is not this Hub, so it was left alone.' }
    }
    return { ok: true, changed: false, text: 'The Hub was not running.' }
  })

  await step('sharing', async () => {
    const statePath = path.join(data, 'sharing.json')
    if (!fs.existsSync(statePath)) return { ok: true, changed: false, text: 'Nothing was left shared.' }
    const { cleanupLeftovers } = require('./sharing')
    const r = await cleanupLeftovers({ statePath })
    if (r.left.length) return { ok: false, changed: false, text: 'Tailscale may still serve port ' + r.left.join(', ') + '; run tailscale serve --https=<port> off.' }
    return { ok: true, changed: false, text: 'Nothing is left shared.' }
  })

  await step('https', async () => {
    const https = require('./https')
    if (!https.tailscaleBin()) return { ok: true, changed: false, text: 'Tailscale is not installed.' }
    const s = https.status(proxyPort)
    if (!s.on) return { ok: true, changed: false, text: 'Tailscale\'s HTTPS does not point at the Hub.' }
    https.turnOff()
    return { ok: true, changed: true, text: 'Turned off Tailscale\'s HTTPS for the Hub.' }
  })

  await step('hooks', async () => {
    const results = require('./hooks').uninstall({})
    const bad = results.filter((r) => r.error)
    const changed = results.filter((r) => r.changed)
    if (bad.length) return { ok: false, changed: changed.length > 0, text: 'Could not change ' + bad.map((r) => r.file + ' (' + r.error + ')').join(', ') + '.' }
    return { ok: true, changed: changed.length > 0, text: changed.length ? 'Took the Hub\'s hooks out of ' + changed.map((r) => r.file).join(', ') + '.' : 'The Hub\'s hooks were not in Claude Code\'s settings.' }
  })

  await step('data', async () => {
    if (o.keepData) return { ok: true, changed: false, text: 'Kept the data folder ' + data + ' (as asked).' }
    if (!fs.existsSync(data)) return { ok: true, changed: false, text: 'There was no data folder.' }
    fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    return { ok: true, changed: true, text: 'Deleted the data folder ' + data + '.' }
  })

  await step('sign-in', async () => autostart.signInStep(o.startupDir))

  return steps
}

function askLine(question) {
  return new Promise((resolve) => {
    process.stdout.write(question)
    let got = ''
    const done = () => { process.stdin.pause(); resolve(got.split(/\r?\n/)[0].trim()) }
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (d) => { got += d; if (/\n/.test(got)) done() })
    process.stdin.on('end', done)
    process.stdin.resume()
  })
}

module.exports = { removeAll, runForget }

if (require.main === module) {
  const { DATA, PORT, PROXY_PORT } = require('./server')
  const argv = process.argv.slice(2)
  const json = argv.includes('--json')
  const out = (s) => process.stdout.write(s + '\n')
  ;(async () => {
    if (!argv.includes('--yes')) {
      const typed = await askLine('This removes Awaydesk from this PC: Remote access, start at sign-in, the running Hub, its hooks in Claude Code' +
        (argv.includes('--keep-data') ? '' : ' and its data folder ' + DATA) + '.\nType yes to go on: ')
      if (typed.toLowerCase() !== 'yes') {
        if (json) out(JSON.stringify({ step: 'done', ok: false, changed: false, text: 'Not confirmed; nothing was changed.' }))
        else out('Not confirmed; nothing was changed.')
        process.exit(2)
      }
    }
    const steps = await removeAll({ data: DATA, port: PORT, proxyPort: PROXY_PORT, keepData: argv.includes('--keep-data') },
      (s) => out(json ? JSON.stringify(s) : (s.ok ? 'ok      ' : 'FAILED  ') + s.step.padEnd(13) + s.text))
    const ok = steps.every((s) => s.ok)
    if (json) out(JSON.stringify({ step: 'done', ok, changed: steps.some((s) => s.changed), text: '' }))
    else out(ok ? 'Awaydesk is removed from this PC.' : 'Done, except the steps marked FAILED above.')
    process.exit(ok ? 0 : 1)
  })()
}
