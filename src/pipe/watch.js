const { normSerial } = require('./issuer')

const EVERY_MS = 6 * 60 * 60 * 1000

const normIssuer = (n) => String(n || '').split(/\n|,\s*(?=[A-Za-z0-9.]+=)/).map((p) => p.trim().toLowerCase()).filter(Boolean).join('\n')

function compare(found, known) {
  const serials = new Set((known.serials || []).map(normSerial))
  const pairs = new Set((known.pairs || []).map((p) => normSerial(p.serial) + '|' + normIssuer(p.issuer)))
  const shas = new Set((known.sha256s || []).map((s) => String(s).toLowerCase()))
  const unknown = []
  for (const f of found) {
    const s = f.serial ? normSerial(f.serial) : null
    const h = f.sha256 ? String(f.sha256).toLowerCase() : null
    const i = f.issuer ? normIssuer(f.issuer) : null
    if ((s && serials.has(s)) || (s && i && pairs.has(s + '|' + i)) || (h && shas.has(h))) continue
    if (!s && !h) continue
    unknown.push({ serial: s, sha256: h, notBefore: f.notBefore || null })
  }
  return { unknown }
}

function publicSearch(o) {
  const doFetch = (o && o.fetch) || ((...a) => fetch(...a))
  const get = async (url) => {
    const res = await doFetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'remote-cc-hub-cert-watch' }, signal: AbortSignal.timeout(60000) })
    if (!res.ok) throw new Error('answered ' + res.status)
    return res.json()
  }
  async function crtsh(name) {
    const j = await get('https://crt.sh/?q=' + encodeURIComponent('%.' + name) + '&output=json&exclude=expired')
    if (!Array.isArray(j)) throw new Error('not a list')
    return j.map((e) => ({ serial: e.serial_number, issuer: e.issuer_name, notBefore: e.not_before, names: String(e.name_value || '').split('\n') }))
  }
  async function certspotter(name) {
    const j = await get('https://api.certspotter.com/v1/issuances?domain=' + encodeURIComponent(name) + '&include_subdomains=true&expand=dns_names')
    if (!Array.isArray(j)) throw new Error('not a list')
    return j.map((e) => ({ sha256: e.cert_sha256, notBefore: e.not_before, names: e.dns_names || [] }))
  }
  return async function search(name) {
    try { return await crtsh(name) } catch (e1) {
      try { return await certspotter(name) } catch (e2) {
        throw new Error('crt.sh ' + (e1.message || 'failed') + '; Cert Spotter ' + (e2.message || 'failed'))
      }
    }
  }
}

class Watch {
  constructor(o) {
    this.o = o
    this.t = o.timers || { setTimeout, clearTimeout, now: () => Date.now() }
    this.everyMs = o.everyMs || EVERY_MS
    this.timer = null
    this.last = null
  }
  start(firstInMs) {
    this.stop()
    this.timer = this.t.setTimeout(() => this.tick(), firstInMs == null ? 60 * 1000 : firstInMs)
    if (this.timer && this.timer.unref) this.timer.unref()
  }
  stop() { if (this.timer) this.t.clearTimeout(this.timer); this.timer = null }
  async tick() {
    this.timer = null
    await this.check()
    this.timer = this.t.setTimeout(() => this.tick(), this.everyMs)
    if (this.timer && this.timer.unref) this.timer.unref()
  }
  async check() {
    let r
    try {
      const names = this.o.names ? this.o.names() : [this.o.name]
      let found = []
      for (const [i, n] of names.entries()) {
        try { found = found.concat(await this.o.search(n)) } catch (e) { if (i === 0) throw e }
      }
      r = Object.assign({ at: this.t.now(), ok: true }, compare(found, this.o.known()))
      const seen = new Set()
      r.unknown = r.unknown.filter((u) => { const k = u.serial + '|' + u.sha256; if (seen.has(k)) return false; seen.add(k); return true })
    } catch (e) {
      r = { at: this.t.now(), ok: false, unknown: [], error: String((e && e.message) || e).slice(0, 200) }
    }
    r.caa = null
    if (this.o.caa) {
      try {
        const c = await this.o.caa()
        r.caa = { state: c.ok || c.clean ? 'ok' : c.wrong ? 'wrong' : 'failed', oneService: !c.ok && !!c.clean, show: String(c.show || '').slice(0, 2000), digest: c.digest || null,
          wrongSets: Array.isArray(c.wrongSets) ? c.wrongSets.slice(0, 50) : [] }
      } catch (e) { r.caa = { state: 'failed', oneService: false, show: '', digest: null, wrongSets: [] } }
    }
    this.last = r
    try { this.o.onResult(r) } catch {  }
    return r
  }
}

module.exports = { Watch, compare, normIssuer, publicSearch, EVERY_MS }
