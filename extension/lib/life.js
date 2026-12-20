const fs = require('fs')
const path = require('path')
const copy = require('./copy')
const hub = require('./hub')
const { withLock } = require('./lock')
const { MAC_AGENT } = require('./places')

function compareVersions(a, b) {
  const pa = String(a || '0').split(/[.-]/).map((x) => Number(x) || 0)
  const pb = String(b || '0').split(/[.-]/).map((x) => Number(x) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1
  }
  return 0
}

function remoteOutcome(phone, now) {
  const said = (x) => (typeof x === 'string' && x.trim() ? x.trim() : null)
  if (!phone || !phone.setUp) return { outcome: 'needs-setup', text: null }
  const s = phone.service || {}
  const le = s.lastError || {}
  if (s.kind === 'refused') return { outcome: 'refused', text: said(le.text) || said(phone.problem) }
  if (s.waiting || (phone.cert && phone.cert.expiresAt <= (now || Date.now()))) return { outcome: 'renewing', text: said(phone.problem) }
  if (phone.on && phone.state === 'problem') return { outcome: 'problem', text: said(phone.problem) || said(phone.warning) || said(le.text) }
  return { outcome: phone.state === 'on' ? 'on' : phone.on ? 'connecting' : 'off', text: null }
}

function jsonLines(out) {
  const all = []
  for (const l of String(out || '').split(/\r?\n/)) { try { const j = JSON.parse(l); if (j && typeof j === 'object') all.push(j) } catch {  } }
  return { last: all.length ? all[all.length - 1] : null, all }
}

function hooksOutcome(c) {
  const out = String(c.out || '')
  if (c.code !== 0) return { ran: false, leftAlone: false, text: out.trim() || 'The hooks program did not run.', leftovers: [] }
  const j = jsonLines(out).last
  if (j && Array.isArray(j.results)) {
    const main = j.results.filter((r) => !r.leftover && r.error)
    return { ran: true, leftAlone: main.length > 0, text: main.map((r) => r.error).join(' ') || null, leftovers: j.results.filter((r) => r.leftover && r.error).map((r) => r.file) }
  }
  const first = out.split(/\r?\n/).find((l) => l.trim()) || ''
  return { ran: true, leftAlone: /^left alone/.test(first), text: /^left alone/.test(first) ? first.trim() : null, leftovers: [] }
}

function createLife(p, o) {
  o = o || {}
  const v = p.version
  const locked = (fn) => withLock(p.lock, fn, { waitMs: o.lockWaitMs })
  const manifest = () => copy.readManifest(p.bundle.manifest)
  const record = () => copy.readCurrent(p.current)
  const isSetUp = () => { const r = record(); return !!(r && r.setUp) }

  const ensureCopy = () => copy.install({ from: p.bundle.dir, to: p.copy(v), manifest: manifest() })

  function write(cur, extra) {
    copy.writeCurrent(p.current, Object.assign({}, cur || {}, { setUp: true, version: v, hub: p.hubOf(v), node: p.nodeOf(v) }, extra || {}))
  }

  async function setup() {
    const d0 = record()
    if (d0 && d0.setUp && d0.disabled) return { result: 'disabled', disabled: d0.disabled, waited: false }
    const pr0 = await hub.probe(p)
    if (pr0.state === 'other' || pr0.state === 'other-hub') return { result: 'other', probe: pr0, waited: false }
    const { waited, value } = await locked(async () => {
      const cur = record()
      if (cur && cur.setUp && cur.disabled) return { result: 'disabled', disabled: cur.disabled }
      const pr = await hub.probe(p)
      if (pr.state === 'other' || pr.state === 'other-hub') return { result: 'other', probe: pr }
      if (cur && cur.setUp && cur.version === v && pr.state === 'ours' && pr.version === v) {
        await hub.signInOn(p, v)
        write(cur, { startWithWindows: true })
        return { result: 'already' }
      }
      let c
      try { c = await ensureCopy() } catch (e) { return { result: 'failed', step: 'copy', text: e.message } }
      if (!fs.existsSync(p.data)) { fs.mkdirSync(p.data, { recursive: true }); fs.writeFileSync(p.made, 'Awaydesk made this folder when it was set up.\n') }
      const hk = await hub.hooksInstall(p, v)
      if (hk.code !== 0) return { result: 'failed', step: 'hooks', text: hk.out.trim() }
      if (pr.state === 'ours') await hub.stop(p, v)
      write(cur, { startWithWindows: true, setUpAt: new Date().toISOString() })
      const started = await hub.start(p, v, o.startWaitMs)
      const si = await hub.signInOn(p, v)
      if (!started) return { result: 'failed', step: 'start', text: 'The Hub did not answer after it was started.', copied: c.copied }
      if (si.code !== 0) return { result: 'failed', step: 'sign-in', text: si.out.trim() }
      const gone = await copy.removeOlder(p.root, v)
      return { result: 'done', copied: c.copied, repaired: c.repaired, gone }
    })
    return Object.assign({ waited }, value)
  }

  async function ensure() {
    const cur0 = record()
    if (!cur0 || !cur0.setUp) return { result: 'not-set-up' }
    if (cur0.disabled && compareVersions(v, cur0.version) <= 0) return offAnswer(cur0, false)
    const pr0 = await hub.probe(p)
    if (cur0.version === v && pr0.state === 'ours' && pr0.version === v) return { result: 'running', waited: false }
    if (pr0.state === 'other' || pr0.state === 'other-hub') return { result: 'other', probe: pr0 }
    const { waited, value } = await locked(async () => {
      const cur = record()
      if (!cur || !cur.setUp) return { result: 'not-set-up' }
      if (cur.disabled) return compareVersions(v, cur.version) > 0 ? updateWhileOff(cur) : offAnswer(cur)
      const pr = await hub.probe(p)
      if (pr.state === 'other' || pr.state === 'other-hub') return { result: 'other', probe: pr }
      const cmp = compareVersions(v, cur.version)
      if (cmp > 0) return update(cur, pr)
      if (cmp < 0) {
        if (pr.state === 'ours') return { result: 'older' }
        const ok = fs.existsSync(p.nodeOf(cur.version)) && (await hub.start(p, cur.version, o.startWaitMs))
        return ok ? { result: 'started', older: true } : { result: 'failed', text: 'The Hub did not answer after it was started.' }
      }
      if (pr.state === 'ours' && pr.version === v) return { result: 'running' }
      let c
      try { c = await ensureCopy() } catch (e) { return { result: 'failed', step: 'copy', text: e.message } }
      if (pr.state === 'ours') await hub.stop(p, v)
      const started = await hub.start(p, v, o.startWaitMs)
      if (!started) return { result: 'failed', step: 'start', text: 'The Hub did not answer after it was started.' }
      return { result: 'started', repaired: c.repaired, bad: c.bad }
    })
    return Object.assign({ waited }, value)
  }

  async function update(cur, pr) {
    const from = cur.version
    let c
    try { c = await ensureCopy() } catch (e) { return { result: 'update-failed', from, text: e.message } }
    if (pr.state === 'ours') await hub.stop(p, v)
    const started = await hub.start(p, v, o.startWaitMs)
    if (!started) {
      await hub.stop(p, v)
      const back = fs.existsSync(p.nodeOf(from)) && (await hub.start(p, from, o.startWaitMs))
      return { result: 'update-failed', from, back, text: 'The new Hub did not answer after it was started.' }
    }
    if (cur.startWithWindows !== false) await hub.signInOn(p, v)
    write(cur, { updatedAt: new Date().toISOString(), from })
    const gone = await copy.removeOlder(p.root, v)
    return { result: 'updated', from, gone, copied: c.copied }
  }

  function offAnswer(cur, waited) {
    const d = cur.disabled
    return Object.assign({ result: 'disabled', disabled: d, unfinished: d.finished === false }, waited === false ? { waited: false } : {})
  }

  async function updateWhileOff(cur) {
    const from = cur.version
    try { await ensureCopy() } catch (e) { return Object.assign(offAnswer(cur), { update: 'failed', from, text: e.message }) }
    write(cur, { updatedAt: new Date().toISOString(), from })
    const gone = await copy.removeOlder(p.root, v)
    return Object.assign(offAnswer(record()), { update: 'copied', from, gone })
  }

  async function runOf(use, script, args, timeoutMs) {
    const r = await hub.run(p, use, script, args, { timeoutMs: timeoutMs || 60000 })
    const j = jsonLines(r.out)
    return { ok: r.code === 0, code: r.code, out: r.out, json: j.last, lines: j.all }
  }

  const mac = (p.platform || process.platform) === 'darwin'
  const accessFile = () => path.join(p.data, 'pipe', 'config.json')
  const accessSetUp = () => fs.existsSync(accessFile())
  const accessOn = () => { try { return JSON.parse(fs.readFileSync(accessFile(), 'utf8')).enabled === true } catch { return false } }
  const startupLeft = async (use) => {
    const left = []
    let own = null
    if ((p.platform || process.platform) === 'win32') {
      if (p.env.APPDATA) own = path.join(p.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Awaydesk.lnk')
    } else if (mac) own = path.join(p.home, 'Library', 'LaunchAgents', MAC_AGENT)
    if (own && fs.existsSync(own)) left.push(own)
    const c = await runOf(use, 'autostart.js', ['status', '--json'], 30000)
    const files = c.ok && c.json && c.json.signIn && Array.isArray(c.json.signIn.files) ? c.json.signIn.files : null
    if (!files) return left.length ? left : ['?']
    for (const f of files) if (typeof f === 'string' && fs.existsSync(f) && !left.includes(f)) left.push(f)
    return left
  }

  async function disable(opt) {
    opt = opt || {}
    const cur0 = record()
    if (!cur0 || !cur0.setUp) return { result: 'not-set-up' }
    if (opt.finish && !(cur0.disabled && cur0.disabled.finished === false)) return { result: 'already' }
    const steps = []
    const tell = (s) => { steps.push(s); if (opt.onStep) { try { opt.onStep(s) } catch {  } } }
    const { waited, value } = await locked(async () => {
      let cur = record()
      if (!cur || !cur.setUp) return { result: 'not-set-up' }
      if (opt.finish && !(cur.disabled && cur.disabled.finished === false)) return { result: 'already' }
      const was = cur.disabled || null
      let kept = !was || was.kept !== false
      const deleteAsked = kept && (!!opt.deleteRecord || !!(was && was.deleteAsked))
      const before = was && was.before ? was.before : { startWithWindows: cur.startWithWindows !== false, accessOn: accessOn() }
      const at = opt.finish && was && was.at ? was.at : new Date().toISOString()
      const off = (finished) => ({ disabled: { at, kept, finished, deleteAsked: kept && deleteAsked, before }, startWithWindows: false })
      write(cur, Object.assign(off(false), { version: cur.version, hub: p.hubOf(cur.version), node: p.nodeOf(cur.version) }))
      let use = cur.version
      if (!fs.existsSync(p.nodeOf(use))) { try { await ensureCopy(); use = v } catch {  } }
      const failed = []
      let stopped = false
      const step = async (name, fn) => {
        if (stopped || (opt.stop && opt.stop())) { stopped = true; return { state: 'skipped' } }
        tell({ step: name, state: 'running' })
        let r
        try { r = await fn() } catch (e) { r = { state: 'failed', text: e.message } }
        if (r.state === 'failed') failed.push(name)
        tell(Object.assign({ step: name }, r))
        return r
      }
      const accessOff = async () => {
        if (!accessSetUp()) return { state: 'skipped' }
        const c = await runOf(use, 'pipe/setup.js', ['off', '--json'])
        if (c.ok && !accessOn()) return { state: 'done' }
        return { state: 'failed', text: (c.json && c.json.text) || String(c.out).trim() || 'Remote access is still on.' }
      }
      await step('access', accessOff)
      await step('windows', async () => {
        const c = await hub.signInOff(p, use)
        const left = await startupLeft(use)
        if (c.code === 0 && !left.length) return { state: 'done' }
        return { state: 'failed', text: left.length ? (mac ? 'Awaydesk still starts when you log in: its entry could not be taken out of ~/Library/LaunchAgents.' : 'Start with Windows is still on: its entry could not be taken out of the Startup folder.')
          : String(c.out).trim() || (mac ? 'Awaydesk could not be stopped from starting when you log in.' : 'Start with Windows could not be turned off.') }
      })
      await step('devices', async () => {
        const pr = await hub.probe(p)
        if (pr.state === 'ours' || pr.state === 'other-hub') {
          const cn = await hub.pipe(p, 'cancel')
          const a = await hub.pipe(p, 'removeAllDevices')
          if (cn.code === 200 && cn.json && cn.json.ok && a.code === 200 && a.json && a.json.ok) return { state: 'done', removed: a.json.removed }
        }
        const c = await runOf(use, 'devices.js', ['remove-all', '--codes', '--json'])
        return c.ok && c.json && c.json.ok ? { state: 'done', removed: c.json.removed } : { state: 'failed', text: (c.json && c.json.error) || String(c.out).trim() }
      })
      if (deleteAsked) {
        await step('record', async () => {
          if (!accessSetUp()) { kept = false; return { state: 'skipped' } }
          const c = await runOf(use, 'pipe/setup.js', ['forget', '--json'], 3 * 60 * 1000)
          const end = c.lines.filter((j) => j.step === 'done').pop()
          const said = c.lines.some((j) => /^The (relay|Awaydesk \(beta\) service) forgot this PC\.$/.test(String(j.text || '')))
          if (!(c.ok && end && end.ok && said)) return { state: 'failed', text: (end && !end.ok && end.text) || 'The Awaydesk (beta) service could not be reached to delete this PC\'s record.' }
          kept = false
          return { state: 'done' }
        })
      }
      await step('hooks', async () => {
        const h = hooksOutcome(await hub.hooksUninstall(p, use))
        if (!h.ran) return { state: 'failed', text: h.text }
        const extra = h.leftovers.length ? { leftovers: h.leftovers } : {}
        return Object.assign(h.leftAlone ? { state: 'skipped', leftAlone: true, text: h.text } : { state: 'done' }, extra)
      })
      await step('stop', async () => {
        const now = await hub.probe(p)
        if (now.state === 'none') return { state: 'skipped' }
        const ver = now.state === 'ours' && fs.existsSync(p.nodeOf(now.version)) ? now.version : use
        if (await hub.stop(p, ver)) return { state: 'done' }
        return { state: 'failed', text: now.state === 'other' ? 'Another program is using the port, or the Hub does not answer; it was left running.' : 'The Hub is still running after being asked to stop.' }
      })
      if (!stopped && accessOn() && !failed.includes('access')) { const again = await accessOff(); if (again.state === 'failed') failed.push('access') }
      cur = record()
      const finished = failed.length === 0 && !stopped
      write(cur, Object.assign(off(finished), { version: cur.version, hub: p.hubOf(cur.version), node: p.nodeOf(cur.version) }))
      return { result: stopped ? 'stopped' : finished ? 'done' : 'partly', failed, kept }
    })
    return Object.assign({ waited, steps }, value)
  }

  async function turnOn(opt) {
    opt = opt || {}
    const cur0 = record()
    if (!cur0 || !cur0.setUp) return { result: 'not-set-up' }
    const steps = []
    const tell = (s) => { steps.push(s); if (opt.onStep) { try { opt.onStep(s) } catch {  } } }
    const { waited, value } = await locked(async () => {
      const cur = record()
      if (!cur || !cur.setUp) return { result: 'not-set-up' }
      const pr = await hub.probe(p)
      if (pr.state === 'other' || pr.state === 'other-hub') return { result: 'other', probe: pr }
      const use = compareVersions(v, cur.version) >= 0 ? v : cur.version
      if (use === v) { try { await ensureCopy() } catch (e) { return { result: 'failed', step: 'copy', text: e.message, on: [] } } }
      const before = (cur.disabled && cur.disabled.before) || {}
      const wantWindows = before.startWithWindows !== false
      const wantAccess = before.accessOn !== false
      const done = []
      const fail = async (name, text) => {
        tell({ step: name, state: 'failed', text })
        const on = []
        const undo = ['start', 'windows'].includes(name) ? done.concat([name]) : done
        for (const s of undo.slice().reverse()) {
          if (s === 'windows') { const c = await hub.signInOff(p, use); if (c.code !== 0 || (await startupLeft(use)).length) on.push(s) }
          if (s === 'hooks') { const h = hooksOutcome(await hub.hooksUninstall(p, use)); if (!h.ran) on.push(s) }
          if (s === 'access') { const a = await hub.pipe(p, 'enable', 0, { on: false }); if (!(a.code === 200 && a.json && a.json.ok) && accessOn()) on.push(s) }
          if (s === 'start') { if (!(await hub.stop(p, use))) on.push(s) }
        }
        return { result: 'failed', step: name, text, on }
      }
      tell({ step: 'start', state: 'running' })
      if (!(pr.state === 'ours' && pr.version === use)) {
        if (pr.state === 'ours') await hub.stop(p, use)
        if (!(await hub.start(p, use, o.startWaitMs))) return fail('start', 'The Hub did not answer after it was started.')
      }
      done.push('start')
      tell({ step: 'start', state: 'done' })
      const deleted = cur.disabled && cur.disabled.kept === false
      const needsSetup = deleted || !accessSetUp()
      tell({ step: 'access', state: 'running' })
      if (needsSetup || !wantAccess) tell({ step: 'access', state: 'skipped' })
      else {
        const a = await hub.pipe(p, 'enable', 0, { on: true })
        if (!(a.code === 200 && a.json && a.json.ok)) return fail('access', (a.json && a.json.error) || 'The Hub did not answer.')
        done.push('access')
        tell({ step: 'access', state: 'done' })
      }
      tell({ step: 'hooks', state: 'running' })
      const h = hooksOutcome(await hub.hooksInstall(p, use))
      if (!h.ran) return fail('hooks', h.text)
      if (h.leftAlone) tell({ step: 'hooks', state: 'skipped', leftAlone: true, text: h.text })
      else { done.push('hooks'); tell({ step: 'hooks', state: 'done' }) }
      tell({ step: 'windows', state: 'running' })
      if (!wantWindows) tell({ step: 'windows', state: 'skipped' })
      else {
        const si = await hub.signInOn(p, use)
        if (si.code !== 0) return fail('windows', String(si.out).trim() || (mac ? 'Awaydesk could not be set to start when you log in.' : 'Start with Windows could not be turned on.'))
        done.push('windows')
        tell({ step: 'windows', state: 'done' })
      }
      const now = record()
      const rest = Object.assign({}, now)
      delete rest.disabled
      copy.writeCurrent(p.current, Object.assign(rest, { setUp: true, startWithWindows: wantWindows, version: use, hub: p.hubOf(use), node: p.nodeOf(use), turnedOnAt: new Date().toISOString() }))
      if (use === v) await copy.removeOlder(p.root, v)
      const st = await hub.status(p)
      const ro = needsSetup ? { outcome: 'needs-setup', text: null } : remoteOutcome(st && st.phone, Date.now())
      return Object.assign({ result: 'done', needsSetup, remote: ro.outcome, remoteText: ro.text }, h.leftAlone ? { hooks: 'left-alone', hooksText: h.text } : {})
    })
    return Object.assign({ waited, steps }, value)
  }

  async function stopNow() {
    const cur = record()
    if (!cur || !cur.setUp) return { result: 'not-set-up' }
    const { value } = await locked(async () => {
      const pr = await hub.probe(p)
      if (pr.state === 'none') return { result: 'not-running' }
      if (pr.state !== 'ours') return { result: 'other', probe: pr }
      const use = fs.existsSync(p.nodeOf(pr.version)) ? pr.version : cur.version
      return (await hub.stop(p, use)) ? { result: 'stopped' } : { result: 'failed', text: 'The Hub is still running after being asked to stop.' }
    })
    return value
  }

  async function startWithWindows(on) {
    const cur = record()
    if (!cur || !cur.setUp) return { result: 'not-set-up' }
    const { value } = await locked(async () => {
      const now = record()
      if (on && now.disabled) return { result: 'disabled', disabled: now.disabled }
      const r = on ? await hub.signInOn(p, now.version) : await hub.signInOff(p, now.version)
      if (r.code !== 0) return { result: 'failed', text: r.out.trim() }
      write(now, { startWithWindows: !!on, version: now.version, hub: p.hubOf(now.version), node: p.nodeOf(now.version) })
      return { result: on ? 'on' : 'off' }
    })
    return value
  }

  async function replace() {
    const { value } = await locked(async () => {
      const pr = await hub.probe(p)
      if (pr.state === 'none' || pr.state === 'ours') return { result: 'gone' }
      if (pr.state !== 'other-hub') return { result: 'cannot', probe: pr }
      try { await ensureCopy() } catch (e) { return { result: 'failed', step: 'copy', text: e.message } }
      if (!(await hub.stop(p, v))) return { result: 'failed', text: 'The other Hub is still running after being asked to stop.' }
      const cur = record()
      const use = cur && cur.setUp && fs.existsSync(p.nodeOf(cur.version)) ? cur.version : v
      const si = cur && cur.setUp && (cur.startWithWindows === false || cur.disabled) ? await hub.signInOff(p, use) : await hub.signInOn(p, use)
      return { result: 'stopped', folder: pr.folder, signIn: si.code === 0 }
    })
    return value
  }

  return { setup, ensure, update, disable, turnOn, stopNow, startWithWindows, replace, isSetUp, record, ensureCopy, locked, compareVersions }
}

module.exports = { createLife, compareVersions, remoteOutcome }
