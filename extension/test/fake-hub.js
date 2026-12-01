const { sleep } = require('./world')

const HUBS = {
  closed: 'New device connections are paused for now. Nothing on your PC was changed. Please try again later.',
  invite: 'Remote access needs an invite code for now. Enter the code you were given.',
  waitingCeiling: 'This week’s slots for new device connections are taken. Your PC will try again by itself on Dec 4, 9:00 AM. You don’t need to do anything.',
}

function fakeHub() {
  const h = {
    calls: [], setups: [], down: false, nextTicketIn: 600000, ticketError: null, enableError: null, resetError: null,
    phone: { ok: true, setUp: false, on: false, state: 'off', problem: null, host: null, warning: null, notice: null, service: null },
    devices: [], script: () => [], n: 0,
  }
  h.count = (a) => h.calls.filter((c) => c[0] === a).length
  h.pipe = async (action, extra) => {
    h.calls.push([action, extra])
    if (h.down) return { code: 0, json: null }
    if (h.noAccess) return { code: 404, json: null }
    if (action === 'status') return { code: 200, json: h.phone }
    if (action === 'devices') return { code: 200, json: { ok: true, devices: h.devices } }
    if (action === 'ticket') {
      if (h.ticketError) return { code: 200, json: { ok: false, error: h.ticketError } }
      h.n++
      return { code: 200, json: { ok: true, url: 'https://abcd1234ef.pc-' + h.n + '.example/#p=' + 'T'.repeat(21) + h.n, expiresAt: Date.now() + h.nextTicketIn } }
    }
    if (action === 'cancel') return { code: 200, json: { ok: true } }
    if (action === 'removeDevice') {
      if (!h.devices.some((d) => d.id === extra.id)) return { code: 200, json: { ok: false, error: 'That device is not connected any more.' } }
      h.devices = h.devices.filter((d) => d.id !== extra.id)
      return { code: 200, json: { ok: true, devices: h.devices } }
    }
    if (action === 'enable') {
      if (h.enableError) return { code: 200, json: Object.assign({}, h.phone, { ok: false, error: h.enableError }) }
      h.phone = Object.assign({}, h.phone, { on: extra.on, state: extra.on ? 'on' : 'off' })
      return { code: 200, json: Object.assign({ ok: true }, h.phone) }
    }
    if (action === 'reset') {
      if (h.resetError) return { code: 200, json: Object.assign({}, h.phone, { ok: false, error: h.resetError }) }
      h.devices = []
      return { code: 200, json: Object.assign({ ok: true }, h.phone) }
    }
    return { code: 400, json: null }
  }
  h.setup = (invite, onLine) => {
    h.setups.push(invite)
    const lines = h.script(invite)
    const done = (async () => { for (const l of lines) { await sleep(5); onLine(typeof l === 'string' ? l : JSON.stringify(l)); if (l && l.step === 'done' && l.ok && l.code !== 'handed-over') h.phone = Object.assign({}, h.phone, { setUp: true, on: true, state: 'on' }) } return { code: 0, out: '' } })()
    return { done, kill() {} }
  }
  h.forgets = []
  h.forgetScript = () => FORGOT
  h.forget = (onLine) => {
    h.forgets.push(['forget', '--json'])
    const lines = h.forgetScript()
    const done = (async () => {
      for (const l of lines) {
        await sleep(5)
        onLine(typeof l === 'string' ? l : JSON.stringify(l))
        if (l && l.step === 'done' && l.ok) { h.phone = Object.assign({}, h.phone, { setUp: false, on: false, state: 'off' }); h.devices = [] }
      }
      return { code: lines.some((l) => l && l.step === 'done' && l.ok) ? 0 : 1, out: '' }
    })()
    return { done, kill() {} }
  }
  return h
}

function engineOf(h) {
  h.rec = h.rec || null
  h.life = []
  h.held = {}
  h.hold = (name) => { let r; const p = new Promise((x) => { r = x }); h.held[name] = { p, r }; return p }
  h.release = (name) => { if (h.held[name]) { h.held[name].r(); delete h.held[name] } }
  const wait = async (name) => { if (h.held[name]) await h.held[name].p }
  h.results = {}
  h.locked = Promise.resolve()
  return {
    record: () => h.rec,
    accessSetUp: () => !!h.phone.setUp && !h.noAccess,
    pipe: h.pipe,
    running: async () => !h.down,
    certSetup: (onLine) => {
      const r = h.setup(null, onLine)
      return { done: (async () => { await wait('cert'); return r.done })(), kill() {} }
    },
    setUpPc: async () => {
      h.life.push('setup')
      await wait('setup')
      if (h.results.setup) return h.results.setup
      h.rec = Object.assign({}, h.rec, { setUp: true }); h.down = false
      return { result: 'done' }
    },
    turnOn: async (opt) => {
      await h.locked
      h.life.push('turnOn')
      for (const s of ['start', 'access', 'hooks', 'windows']) { if (opt.onStep) opt.onStep({ step: s, state: 'running' }); if (s === 'start') await wait('turnOn') }
      const kept = h.rec.disabled.kept !== false
      const rest = Object.assign({}, h.rec); delete rest.disabled; h.rec = rest
      h.down = false
      if (kept && h.phone.setUp) h.phone = Object.assign({}, h.phone, { on: true, state: 'on' })
      return Object.assign({ result: 'done', needsSetup: !kept || !h.phone.setUp, remote: kept ? 'on' : 'needs-setup' }, h.results.turnOn || {})
    },
    disable: async (opt) => {
      if (opt.finish && !(h.rec && h.rec.disabled && h.rec.disabled.finished === false)) return { result: 'already' }
      let free
      const prev = h.locked
      h.locked = new Promise((r) => { free = r })
      await prev
      try {
        if (opt.finish && !(h.rec && h.rec.disabled && h.rec.disabled.finished === false)) return { result: 'already' }
        h.life.push('disable')
        const was = (h.rec && h.rec.disabled) || null
        const wasKept = !(was && was.kept === false)
        const deleteAsked = wasKept && (!!opt.deleteRecord || !!(was && was.deleteAsked))
        const steps = ['access', 'windows', 'devices'].concat(deleteAsked ? ['record'] : [], ['hooks', 'stop'])
        const res = h.results.disable || null
        const failed = res && res.result === 'partly' ? res.failed || [] : []
        h.rec = Object.assign({}, h.rec, { disabled: { kept: wasKept, finished: false, deleteAsked } })
        let stopped = false
        let deleted = false
        for (const s of steps) {
          if (opt.stop && opt.stop()) { stopped = true; break }
          if (opt.onStep) opt.onStep({ step: s, state: 'running' })
          if (s === 'access') { h.phone = Object.assign({}, h.phone, { on: false, state: 'off' }); await wait('disable') }
          if (s === 'devices') h.devices = []
          if (s === 'record' && !failed.includes('record')) { h.phone = Object.assign({}, h.phone, { setUp: false }); deleted = true }
          if (s === 'stop') h.down = true
          if (opt.onStep) opt.onStep({ step: s, state: failed.includes(s) ? 'failed' : 'done' })
        }
        const kept = wasKept && !deleted
        const finished = !stopped && failed.length === 0
        h.rec = Object.assign({}, h.rec, { disabled: { kept, finished, deleteAsked: kept && deleteAsked } })
        if (stopped) return { result: 'stopped', failed: [], kept }
        return res || { result: 'done', failed: [], kept }
      } finally { free() }
    },
    start: async () => { h.life.push('start'); await wait('start'); h.down = false; return { result: 'started' } },
  }
}

const FORGOT = [
  { step: 'info', ok: true, code: null, text: 'Remote access is off.' },
  { step: 'info', ok: true, code: null, text: 'The Awaydesk (beta) service forgot this PC.' },
  { step: 'info', ok: true, code: null, text: 'The relay forgot this PC.' },
  { step: 'info', ok: true, code: null, text: 'Removed the certificate, pass and settings; kept this PC’s keys (npm run pipe:forget -- --all deletes them).' },
  { step: 'done', ok: true, code: null, text: '' },
]

const GOOD = [
  { step: 'identity', ok: true, code: null, text: 'Made this PC’s identity: pc-1' },
  { step: 'info', ok: true, code: null, text: 'Reached the Awaydesk (beta) service (service.example).' },
  { step: 'cert', ok: true, code: null, text: 'Got the certificate for abcd.service.example, valid until 2027-02-20.' },
  { step: 'on', ok: true, code: null, text: 'Remote access is on.' },
  { step: 'done', ok: true, code: null, text: '' },
]
const on = (h) => { h.phone = Object.assign({}, h.phone, { setUp: true, on: true, state: 'on' }) }

module.exports = { HUBS, fakeHub, engineOf, GOOD, FORGOT, on }
