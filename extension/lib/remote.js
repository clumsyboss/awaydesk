const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const contract = require('./remote-contract')
const qr = require('./qr')
const { alive } = require('./lock')

const MEDIA = path.join(__dirname, '..', 'media')
const DETAILS_FILE = path.join(MEDIA, 'remote-access-details.md')
const AGREED = 'awaydesk.remoteAgreed'
const UNDERSTOOD = 'awaydesk.phoneUnderstood'
const FULL = ['install', 'pc', 'certificate']
const QUICK = ['start']
const FAST_MS = 2500
const SLOW_MS = 30000
const SLOW_SETUP_MS = 2 * 60 * 1000
const WATCH_MS = 90 * 1000
const PROGRESS_STALE_MS = 30 * 60 * 1000
const PUSH_WAIT_MS = 5000
const REFUSED_WAIT_MS = 60 * 60 * 1000
const BUSY = ['ca-down', 'busy', 'order-failed', 'unreachable', 'rate', 'bad-answer', 'replay']

const WORDS = {
  otherProgram: 'Another program on this PC is using the port Awaydesk needs, so Remote access cannot start.',
  setupStopped: 'Setting up Remote access stopped before it finished. Try again.',
  disableUnfinished: 'One step could not be completed. Try again.',
  disableRecordKept: 'This PC\'s record on the Awaydesk (beta) service was not deleted. Try again to delete it.',
  disableFailed: 'Disable Awaydesk did not finish. Try again.',
  turnOnFailed: 'Awaydesk could not be turned on. Try again.',
  noCode: 'The Awaydesk (beta) service did not give a code. Try again.',
  noAnswer: 'Awaydesk did not answer. Try again.',
  hooksLeftAlone: 'Awaydesk\'s helpers could not be added to Claude Code\'s settings, because that file is not valid JSON. It was left as it is.',
}

function firstTimeText() {
  return JSON.parse(fs.readFileSync(path.join(MEDIA, 'first-time-text.json'), 'utf8'))
}

const LOCKED = 'LOCKED'
const thrown = (e) => (e && e.code === 'LOCKED' ? LOCKED : null)

const isPlain = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const onlyKeys = (x, keys) => Object.keys(x).every((k) => keys.includes(k))
const ms = (t) => (typeof t === 'number' ? t : Number.isFinite(Date.parse(t)) ? Date.parse(t) : null)
const text = (t) => (typeof t === 'string' && t.trim() ? t.trim() : null)

function checkArgs(action, args) {
  if (!isPlain(args)) return 'An act carries its arguments as args, an object.'
  const keys = { start: ['agreed'], remove: ['id'], access: ['on'], disable: ['deleteRecord'] }[action] || []
  if (!onlyKeys(args, keys)) return 'The action ' + action + ' takes ' + (keys.length ? keys.join(', ') + ' only' : 'no arguments') + '.'
  if (action === 'start' && 'agreed' in args && !(typeof args.agreed === 'string' && args.agreed.length > 0 && args.agreed.length <= 20)) return 'start takes agreed, a string of 1 to 20 characters.'
  if (action === 'remove' && !(typeof args.id === 'string' && args.id.length > 0 && args.id.length <= 100)) return 'remove needs id, a string of 1 to 100 characters.'
  if (action === 'access' && typeof args.on !== 'boolean') return 'access needs on, true or false.'
  if (action === 'disable' && typeof args.deleteRecord !== 'boolean') return 'disable needs deleteRecord, true or false.'
  return null
}

function problemOf(phone, now) {
  if (!phone) return null
  const sv = phone.service || null
  const le = sv && sv.lastError ? sv.lastError : null
  if (sv && sv.waiting) {
    if (le && le.code === 'ceiling') return { kind: 'refused', retryAt: ms(sv.nextAskAt) }
    const next = ms(sv.nextAskAt)
    if (le && le.code === 'rate' && next !== null && next - (typeof now === 'number' ? now : Date.now()) >= REFUSED_WAIT_MS) return { kind: 'refused', retryAt: next }
    if (le && BUSY.includes(le.code)) return { kind: 'unreachable' }
    return null
  }
  const said = text(phone.problem)
  if (sv && sv.kind === 'refused') return { kind: 'service', text: text(le && le.text) || said || WORDS.setupStopped }
  if (phone.on && phone.state === 'problem') {
    if (le && BUSY.includes(le.code) && sv.kind !== 'renewal') return { kind: 'unreachable' }
    if (said && /can.t reach the relay/i.test(said)) return { kind: 'unreachable' }
    if (said) return { kind: 'service', text: said }
  }
  if (!phone.on && said && phone.setUp) return { kind: 'service', text: said }
  const note = text(phone.warning) || text(phone.addressNotChanged)
  if (note) return { kind: 'service', text: note }
  const passing = text(phone.notice)
  return passing ? { kind: 'service', text: passing, passing: true } : null
}

function createRemote(o) {
  const eng = o.engine || null
  const now = o.now || (() => Date.now())
  const log = o.log || (() => {})
  const fastMs = o.fastMs || FAST_MS
  const slowMs = o.slowMs || SLOW_MS
  const slowSetupMs = o.slowSetupMs || SLOW_SETUP_MS
  const watchMs = o.watchMs || WATCH_MS
  const pushWaitMs = o.pushWaitMs || PUSH_WAIT_MS
  const system = () => (['windows', 'mac'].includes(o.platform) ? o.platform : 'other')
  const focused = o.focused || (() => true)
  const store = o.store || { get: () => undefined, update: async () => {} }
  const text0 = o.firstTime || firstTimeText
  const me = process.pid + '-' + crypto.randomBytes(4).toString('hex')

  const known = { phone: null, devices: [], hubDown: false, polled: false, ids: null }
  let work = null
  let pairing = null
  let notice = null
  let failure = null
  let wantCode = false
  let autoTried = false
  let hooksNote = null
  let watchUntil = 0
  let timer = null
  let disposed = false
  let lastPushed = ''
  let pushNoted = ''
  let running = Promise.resolve()
  let chain = Promise.resolve()

  function writeProgress(op) {
    if (!o.progressFile) return
    try { fs.mkdirSync(path.dirname(o.progressFile), { recursive: true }); fs.writeFileSync(o.progressFile, JSON.stringify({ pid: process.pid, id: me, op, at: now() })) } catch (e) { log('remote: progress file: ' + e.message) }
  }
  function clearProgress() {
    if (!o.progressFile) return
    try { const j = JSON.parse(fs.readFileSync(o.progressFile, 'utf8')); if (j && j.id === me) fs.rmSync(o.progressFile, { force: true }) } catch {  }
  }
  function elsewhere() {
    if (!o.progressFile) return null
    let j
    try { j = JSON.parse(fs.readFileSync(o.progressFile, 'utf8')) } catch { return null }
    if (!j || j.id === me || !alive(j.pid) || !(now() - j.at < PROGRESS_STALE_MS)) return null
    return j.op
  }

  const watchFile = () => (o.watchDir ? path.join(o.watchDir, me + '.json') : null)
  function markWatch() {
    const f = watchFile()
    if (!f) return
    try {
      if (watchUntil > now()) { fs.mkdirSync(o.watchDir, { recursive: true }); fs.writeFileSync(f, JSON.stringify({ id: me, pid: process.pid, until: watchUntil })) } else fs.rmSync(f, { force: true })
    } catch (e) { log('remote: watch file: ' + e.code) }
  }
  function watchedAnywhere() {
    if (watchUntil > now()) return true
    if (!o.watchDir) return false
    let names = []
    try { names = fs.readdirSync(o.watchDir) } catch { return false }
    for (const n of names) {
      let j = null
      try { j = JSON.parse(fs.readFileSync(path.join(o.watchDir, n), 'utf8')) } catch { continue }
      if (!j || j.id === me) continue
      if (!alive(j.pid)) { try { fs.rmSync(path.join(o.watchDir, n), { force: true }) } catch {  } continue }
      if (j.until > now()) return true
    }
    return false
  }
  const seenName = (id) => crypto.createHash('sha256').update(String(id)).digest('hex').slice(0, 32)
  function say(what) {
    if (!o.announce) return
    try { o.announce(what) } catch (e) { log('remote: could not say it: ' + ((e && e.message) || e)) }
  }
  function announceDevices() {
    if (!o.seenDir) return
    const names = new Map(known.devices.map((d) => [seenName(d.id), String(d.name || '')]))
    let first = false
    try {
      if (!fs.existsSync(o.seenDir)) {
        const tmp = o.seenDir + '.' + me
        fs.mkdirSync(tmp, { recursive: true })
        for (const n of names.keys()) fs.writeFileSync(path.join(tmp, n), '')
        try { fs.renameSync(tmp, o.seenDir); first = true } catch { fs.rmSync(tmp, { recursive: true, force: true }) }
      }
      if (first) return
      const watched = watchedAnywhere()
      for (const [n, name] of names) {
        try { fs.writeFileSync(path.join(o.seenDir, n), '', { flag: 'wx' }) } catch { continue }
        log('remote: a new device can reach this PC' + (watched ? ' (the pop-up is open, so it says so)' : ''))
        if (!watched) say({ kind: 'device', name })
      }
      for (const n of fs.readdirSync(o.seenDir)) if (!names.has(n)) fs.rmSync(path.join(o.seenDir, n), { force: true })
    } catch (e) { log('remote: seen devices: ' + e.code) }
  }

  function seen() {
    const v = store.get(AGREED)
    if (typeof v === 'string') return v
    return store.get(UNDERSTOOD) ? '1' : null
  }

  function stageNow(rec) {
    if (work && (work.kind === 'setup')) return 'setup'
    if (work && work.kind === 'disable') return 'disabling'
    if (!rec || !rec.setUp) return 'new'
    if (rec.disabled) return 'disabled'
    const p = known.phone
    if (p && !known.hubDown) {
      if (p.setUp) return 'ready'
      return p.service && p.service.waiting ? 'setup' : 'new'
    }
    return eng.accessSetUp() ? 'ready' : 'new'
  }

  function state() {
    const ft = text0()
    const base = { platform: system(), stage: 'new', seen: seen(), firstTime: ft, setup: null, disable: null, disabled: null, problem: null, access: false, devices: [], pairing: null, notice: null }
    if (!eng) return base
    const rec = eng.record()
    const stage = stageNow(rec)
    const s = Object.assign(base, { stage })
    const p = known.hubDown ? null : known.phone
    if (stage === 'setup') {
      if (work && work.kind === 'setup') s.setup = { steps: work.steps.slice(), step: work.step, slow: !!(work.certAt && now() - work.certAt >= slowSetupMs) }
      else s.setup = { steps: FULL.slice(), step: 2, slow: true }
    }
    if (stage === 'disabling') s.disable = { steps: work.steps.slice(), step: work.step }
    if (stage === 'disabled') s.disabled = { kept: rec.disabled.kept !== false }
    const off = stage === 'disabling' || stage === 'disabled'
    if (!off) {
      s.access = !!(known.phone && known.phone.on && known.phone.setUp)
      s.devices = known.devices.map((d) => ({ id: String(d.id), name: String(d.name || ''), connectedAt: ms(d.createdAt), kind: ['phone', 'tablet', 'computer'].includes(d.kind) ? d.kind : 'computer' }))
      s.pairing = pairing ? { url: pairing.url, qr: pairing.qr.slice(), expiresAt: pairing.expiresAt } : null
      s.notice = notice ? { name: notice.name } : null
    }
    const other = !work && (elsewhere() || failure === LOCKED)
    if (other) s.problem = { kind: 'elsewhere' }
    else if (failure) s.problem = { kind: 'service', text: failure === WORDS.disableFailed && stage === 'disabled' ? WORDS.disableUnfinished : failure }
    else if (stage === 'disabled' && rec.disabled.finished === false) s.problem = { kind: 'service', text: rec.disabled.deleteAsked ? WORDS.disableRecordKept : WORDS.disableUnfinished }
    else if (work && work.kind === 'run') s.problem = { kind: 'notRunning', starting: true }
    else if (known.hubDown && !off && !work && rec && rec.setUp) s.problem = { kind: 'notRunning' }
    else if (!off && !(work && work.kind === 'disable')) s.problem = problemOf(p, now())
    if (s.problem && s.problem.kind === 'refused' && s.setup && s.setup.steps.includes('certificate')) s.setup = Object.assign(s.setup, { step: s.setup.steps.indexOf('certificate'), slow: false })
    return s
  }

  async function poll() {
    if (!eng || disposed) return
    const r = await eng.pipe('status')
    if (disposed) return
    if (r && r.json && r.json.ok !== false && typeof r.json.state === 'string') {
      known.hubDown = false
      known.phone = r.json
      const d = await eng.pipe('devices')
      if (disposed) return
      if (d && d.json && Array.isArray(d.json.devices)) known.devices = d.json.devices
    } else if (r && r.code === 404 && eng.running && (await eng.running())) {
      if (disposed) return
      known.hubDown = false
      known.phone = { ok: true, setUp: false, on: false, state: 'off', problem: null, warning: null, notice: null, service: null }
      known.devices = []
    } else known.hubDown = true
    known.polled = true
    afterPoll()
  }

  function afterPoll() {
    const ids = new Set(known.devices.map((d) => d.id))
    if (known.ids && !known.hubDown) {
      const fresh = known.devices.filter((d) => !known.ids.has(d.id))
      if (fresh.length) {
        notice = { name: String(fresh[fresh.length - 1].name || '') }
        if (pairing) { pairing = null; eng.pipe('cancel').catch(() => {}) }
      }
    }
    if (!known.hubDown && known.phone && known.phone.setUp) { known.ids = ids; announceDevices() }
    if (notice && !known.devices.some((d) => d.name === notice.name)) notice = null
    const p = known.phone
    if (wantCode && !work && watchUntil > now() && p && p.setUp && p.on && p.state === 'on' && !known.hubDown) { wantCode = false; void queue(() => startPairing()) }
  }

  async function publish() {
    if (disposed || !o.push) return
    const st = state()
    const j = JSON.stringify(st)
    if (j === lastPushed) return
    lastPushed = j
    let t = null
    const late = new Promise((resolve) => { t = setTimeout(() => resolve('late'), pushWaitMs); if (t.unref) t.unref() })
    try {
      const r = await Promise.race([Promise.resolve().then(() => o.push(st)), late])
      if (r === 'late') {
        const why = 'the Switcher did not answer within ' + Math.round(pushWaitMs / 1000) + ' seconds'
        if (pushNoted !== why) { pushNoted = why; log('remote: could not tell the Switcher: ' + why) }
      } else pushNoted = ''
    } catch (e) {
      const why = contract.isNotFound(e) ? 'the Switcher\'s command is not there (an older Switcher, or it is disabled)' : (e && e.message) || String(e)
      if (pushNoted !== why) { pushNoted = why; log('remote: could not tell the Switcher: ' + why) }
    } finally { clearTimeout(t) }
  }

  const fast = () => !!work || watchUntil > now()
  let planned = 0

  function schedule() {
    if (disposed) return
    clearTimeout(timer)
    planned = fast() ? fastMs : slowMs
    timer = setTimeout(async () => {
      try { if (fast() || focused()) { await poll(); await publish() } } catch (e) { log('remote: ' + e.message) }
      schedule()
    }, planned)
    if (timer.unref) timer.unref()
  }

  async function poke() {
    await poll()
    await publish()
    schedule()
  }

  function queue(fn) {
    const next = chain.then(fn, fn)
    chain = next.catch(() => {})
    return next
  }

  async function changed() { publish().catch((e) => log('remote: ' + ((e && e.message) || e))); schedule() }

  async function startPairing() {
    let p = known.phone
    if (p && p.setUp && !p.on) {
      const r = await eng.pipe('enable', { on: true })
      if (!(r && r.json && r.json.ok)) return (r && r.json && text(r.json.error)) || WORDS.noAnswer
      known.phone = Object.assign({}, p, r.json)
    }
    await eng.pipe('cancel')
    const r = await eng.pipe('ticket')
    if (!(r && r.json && r.json.ok && typeof r.json.url === 'string')) return (r && r.json && text(r.json.error)) || WORDS.noCode
    pairing = { url: r.json.url, qr: qr.make(r.json.url).rows, expiresAt: ms(r.json.expiresAt) }
    notice = null
    if (!(watchUntil > now())) { log('remote: a code to connect a new device was made with no pop-up open'); say({ kind: 'code' }) }
    await changed()
    return null
  }

  async function certificate() {
    work.step = work.steps.indexOf('certificate')
    work.certAt = now()
    await changed()
    let result = null
    const run = eng.certSetup((line) => {
      let j
      try { j = JSON.parse(line) } catch { return }
      if (j && j.step === 'done') result = j
    })
    await run.done
    if (!result) return { text: WORDS.setupStopped }
    if (result.ok && result.code === 'handed-over') { wantCode = true; return {} }
    if (result.ok) return { code: true }
    return { text: text(result.text) || WORDS.setupStopped }
  }

  function start(agreedVersion) {
    const rec = eng.record()
    const quick = !!(rec && rec.setUp && rec.disabled && rec.disabled.kept !== false)
    const mine = work = { kind: 'setup', steps: (quick ? QUICK : FULL).slice(), step: quick ? 0 : 1 }
    failure = null; notice = null
    writeProgress('setup')
    const agreed = agreedVersion ? store.update(AGREED, agreedVersion) : Promise.resolve()
    running = (async () => {
      let end = {}
      try {
        await agreed
        if (rec && rec.setUp && rec.disabled) {
          const t = await eng.turnOn({})
          if (t.result !== 'done' && t.result !== 'other') log('remote: turn on: ' + (t.step || '') + ': ' + (t.text || t.result))
          if (t.hooks === 'left-alone') { hooksNote = WORDS.hooksLeftAlone; log('remote: ' + WORDS.hooksLeftAlone + ' (' + (t.hooksText || '') + ')') } else if (t.result === 'done') hooksNote = null
          if (t.result === 'other') end = { text: WORDS.otherProgram }
          else if (t.result !== 'done') end = { text: WORDS.turnOnFailed }
          else if (t.needsSetup || t.remote === 'needs-setup' || t.remote === 'refused') { work.steps = FULL.slice(); await poll(); end = await certificate() }
          else if (t.remote === 'problem') { await poll(); end = { text: text(t.remoteText) || WORDS.turnOnFailed } }
          else { await poll(); end = { code: true } }
        } else {
          const r = await eng.setUpPc()
          if (r.result === 'other') end = { text: WORDS.otherProgram }
          else if (r.result === 'failed') { log('remote: setup: ' + (r.step || '') + ': ' + (r.text || '')); end = { text: WORDS.setupStopped } }
          else {
            await poll()
            end = known.phone && known.phone.setUp ? { code: true } : await certificate()
          }
        }
      } catch (e) { log('remote: setup: ' + (e && e.stack ? e.stack : e)); end = { text: thrown(e) || WORDS.setupStopped } }
      if (work !== mine) return
      work = null
      clearProgress()
      await poll()
      if (end.text && !problemOf(known.phone, now())) failure = end.text
      if (end.code && watchUntil > now()) { const t = await startPairing(); if (t) failure = t } else if (end.code) wantCode = true
      await changed()
    })()
    return running
  }

  function disable(deleteRecord, finishing) {
    const steps = deleteRecord ? ['devices', 'access', 'record', 'stop'] : ['devices', 'access', 'stop']
    const mine = work = { kind: 'disable', steps, step: 0, deleteRecord, finishing: !!finishing }
    failure = null; pairing = null; notice = null; wantCode = false
    autoTried = true
    writeProgress('disable')
    const at = (name) => (steps.includes(name) && name !== 'devices' ? steps.indexOf(name) : name === 'windows' || name === 'devices' ? steps.indexOf('access') : steps.indexOf('stop'))
    running = (async () => {
      let r = null
      let lockedOut = null
      try {
        r = await eng.disable({ deleteRecord, finish: !!finishing, stop: () => work !== mine, onStep: (s) => { if (work === mine && s && s.state === 'running') { work.step = Math.max(work.step, at(s.step)); void publish() } } })
      } catch (e) { lockedOut = thrown(e); log('remote: disable: ' + (e && e.stack ? e.stack : e)) }
      if (work !== mine) { log('remote: the automatic finish of Disable gave way to Turn on (' + (r ? r.result : 'ended') + ')'); return }
      work = null
      clearProgress()
      known.devices = []
      known.ids = null
      if (r && r.failed && r.failed.length) log('remote: disable ended partly, failed: ' + r.failed.join(', '))
      if (lockedOut) failure = lockedOut
      else if (!r) failure = WORDS.disableFailed
      else if (r.result === 'other') failure = WORDS.otherProgram
      await poll()
      await changed()
    })()
    return running
  }

  const unfinished = (rec) => !!(rec && rec.setUp && rec.disabled && rec.disabled.finished === false)

  async function finish() {
    if (!eng || work || autoTried) return null
    const rec = eng.record()
    if (!unfinished(rec)) return null
    await disable(!!rec.disabled.deleteAsked, true)
    return eng.record()
  }

  function runHub() {
    const mine = work = { kind: 'run' }
    failure = null
    running = (async () => {
      let r = null
      try { r = await eng.start() } catch (e) { failure = thrown(e); log('remote: start: ' + (e && e.message)) }
      if (work !== mine) return
      work = null
      if (r && r.result === 'other') failure = WORDS.otherProgram
      await poll()
      await changed()
    })()
    return running
  }

  const busyText = (what) => 'Awaydesk is ' + what + ' right now.'
  const ok = () => ({ v: contract.CONTRACT, accepted: true })
  const bad = (t) => contract.failure(contract.ERRORS.badRequest, t)
  const no = (t) => contract.failure(contract.ERRORS.failed, t)
  const busy = (what) => contract.failure(contract.ERRORS.busy, busyText(what))

  async function short(fn) {
    return queue(async () => {
      const t = await fn()
      await poll()
      await changed()
      return t ? no(t) : ok()
    })
  }

  async function act(action, args) {
    if (!contract.ACTIONS.includes(action)) return bad('There is no action called ' + action + '.')
    const wrong = checkArgs(action, args)
    if (wrong) return bad(wrong)
    if (action === 'details') {
      if (!o.openDetails) return no('The full details page could not be opened.')
      try { await o.openDetails(DETAILS_FILE) } catch (e) { log('remote: details: ' + ((e && e.message) || e)); return no('The full details page could not be opened.') }
      return ok()
    }
    if (action === 'dismiss') { notice = null; failure = null; await changed(); return ok() }
    if (!eng) return no('Remote access is for Windows and macOS only for now.')
    const rec = eng.record()
    const stage = stageNow(rec)
    const other = elsewhere()
    const open = unfinished(rec)
    if (!work && !other && open && action !== 'start') {
      if (action === 'disable') { disable(args.deleteRecord || !!rec.disabled.deleteAsked); await changed(); return ok() }
      if (!autoTried) {
        void finish()
        await changed()
        return busy('being disabled')
      }
    }
    if (action === 'start') {
      const fresh = stage === 'new' || (stage === 'disabled' && rec.disabled.kept === false)
      const version = String((text0() || {}).version || '')
      if (fresh && args.agreed !== version) return bad('Starting Remote access on a new PC needs agreed, the version of the first-time text the person agreed to (now ' + version + ').')
      if (work && work.kind === 'setup') return ok()
      const giveWay = !!(work && work.kind === 'disable' && work.finishing)
      if (work && !giveWay) return busy(work.kind === 'disable' ? 'being disabled' : 'starting')
      if (other && !(open && other === 'disable')) return busy('busy in another window')
      if (stage === 'ready') return no('Remote access is already set up. connect shows a code.')
      autoTried = true
      start(fresh ? version : null)
      await changed()
      return ok()
    }
    if (stage === 'disabled' && !work) return no('Awaydesk is disabled. Only start (Turn on) works until it is turned on again.')
    if (action === 'disable') {
      if (work) return busy(work.kind === 'disable' ? 'being disabled' : work.kind === 'run' ? 'starting' : 'being set up')
      if (other) return busy('busy in another window')
      if (!rec || !rec.setUp) return no('Awaydesk is not set up on this PC, so there is nothing to disable.')
      disable(args.deleteRecord)
      await changed()
      return ok()
    }
    if (action === 'run') {
      if (stage === 'disabled') return no('Awaydesk is disabled. start turns it on.')
      if (!rec || !rec.setUp) return no('Awaydesk is not set up on this PC yet. start sets it up.')
      if (work && work.kind === 'run') return ok()
      if (work) return busy('busy')
      runHub()
      await changed()
      return ok()
    }
    if (work && work.kind !== 'run') return busy(work.kind === 'disable' ? 'being disabled' : 'being set up')
    if (other) return busy('busy in another window')
    if (stage !== 'ready') return no('Remote access is not set up on this PC.')
    if (action === 'remove' && !known.devices.some((d) => d.id === args.id)) return bad('There is no device with that id.')
    failure = null
    wantCode = false
    if (action === 'connect') return short(() => startPairing())
    if (action === 'cancel') return short(async () => { pairing = null; const r = await eng.pipe('cancel'); return r && r.json && r.json.ok ? null : WORDS.noAnswer })
    if (action === 'remove') return short(async () => { const r = await eng.pipe('removeDevice', { id: args.id }); if (r && r.json && Array.isArray(r.json.devices)) known.devices = r.json.devices; return r && r.json && r.json.ok ? null : (r && r.json && text(r.json.error)) || WORDS.noAnswer })
    if (action === 'access') return short(async () => { const r = await eng.pipe('enable', { on: args.on }); if (!args.on) pairing = null; return r && r.json && r.json.ok ? null : (r && r.json && text(r.json.error)) || WORDS.noAnswer })
    return short(async () => { pairing = null; notice = null; const r = await eng.pipe('reset'); await eng.pipe('cancel'); if (r && r.json && r.json.ok) { known.devices = []; known.ids = new Set() } return r && r.json && r.json.ok ? null : (r && r.json && text(r.json.error)) || WORDS.noAnswer })
  }

  const hello = () => contract.hello(o.version, { platform: system() })
  const firstPoll = eng ? poll().catch((e) => log('remote: ' + e.message)) : Promise.resolve()

  async function answer(req0) {
    try {
      const req = req0 === undefined ? req0 : JSON.parse(JSON.stringify(req0))
      if (!isPlain(req) || req.op === 'hello' || !contract.OPS.awaydesk.includes(req.op) || !Number.isInteger(req.v) || req.v < contract.MIN_OTHER) return contract.respond('awaydesk', req, hello())
      const v = contract.CONTRACT
      if (req.op === 'state') {
        if (!onlyKeys(req, ['v', 'op'])) return bad('state takes no other fields.')
        await Promise.race([firstPoll, new Promise((r) => { const t = setTimeout(r, 3000); if (t.unref) t.unref() })])
        return { v, state: state() }
      }
      if (req.op === 'watch') {
        if (!onlyKeys(req, ['v', 'op', 'on']) || typeof req.on !== 'boolean') return bad('watch needs on, true or false, and nothing else.')
        watchUntil = req.on ? now() + watchMs : 0
        markWatch()
        if (req.on) poke().catch((e) => log('remote: ' + ((e && e.message) || e)))
        else schedule()
        return { v, ok: true }
      }
      if (!onlyKeys(req, ['v', 'op', 'action', 'args']) || typeof req.action !== 'string') return bad('act needs action and args, and nothing else.')
      const a = await act(req.action, req.args)
      log('remote: act ' + JSON.stringify(req.action.slice(0, 40)) + ': ' + (a && a.error ? a.error.code : 'accepted'))
      return a
    } catch (e) {
      log('remote: ' + (e && e.stack ? e.stack : e))
      return contract.failure(contract.ERRORS.failed, 'The answer could not be made: ' + (e && e.message ? e.message : String(e)))
    }
  }

  function dispose() {
    disposed = true
    clearTimeout(timer)
    clearProgress()
    watchUntil = 0
    markWatch()
  }

  if (eng) firstPoll.then(() => publish()).then(() => schedule())

  return {
    answer, state, poll, poke, dispose, finish,
    idle: async () => { await firstPoll; await running; await chain },
    watching: () => watchUntil > now(),
    hooksNote: () => hooksNote,
    delay: () => (fast() ? fastMs : slowMs),
    planned: () => planned,
  }
}

async function openPopup(vscode, reason) {
  try {
    const a = await vscode.commands.executeCommand(contract.COMMANDS.switcher, contract.request('open', { reason }))
    return { opened: !!(a && a.opened), answer: a }
  } catch (e) {
    return contract.isNotFound(e) ? { missing: true } : { failed: (e && e.message) || String(e) }
  }
}

module.exports = { createRemote, openPopup, problemOf, checkArgs, firstTimeText, DETAILS_FILE, WORDS, AGREED, UNDERSTOOD, FULL, QUICK, WATCH_MS }
