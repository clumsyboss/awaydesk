const crypto = require('crypto')

function caaWanted(domain, accountUrl) {
  const v = 'letsencrypt.org; validationmethods=dns-01; accounturi=' + accountUrl
  return {
    [domain]: [{ flags: 0, tag: 'issue', value: v }, { flags: 0, tag: 'issuewild', value: v }],
    ['relay.' + domain]: [{ flags: 0, tag: 'issue', value: 'letsencrypt.org; validationmethods=http-01' }, { flags: 0, tag: 'issuewild', value: ';' }],
  }
}

function caaKey(r) {
  const tag = String(r.tag).toLowerCase()
  let v = String(r.value)
  if (tag === 'issue' || tag === 'issuewild') {
    const parts = v.split(';').map((x) => x.trim())
    const who = parts.shift().toLowerCase()
    const params = parts.filter(Boolean).map((p) => { const i = p.indexOf('='); return i < 0 ? p.toLowerCase() : p.slice(0, i).trim().toLowerCase() + '=' + p.slice(i + 1).trim() }).sort()
    v = [who].concat(params).join('; ')
  }
  return Number(r.flags) + ' ' + tag + ' "' + v + '"'
}

const GRANTS = new Set(['issue', 'issuewild'])
const granting = (list) => (list || []).filter((r) => !r || GRANTS.has(String(r.tag).toLowerCase()) || Number(r.flags) < 0)

function caaExact(seen, want) {
  const a = granting(seen).map(caaKey).sort()
  const b = want.map(caaKey).sort()
  return a.length === b.length && a.every((x, i) => x === b[i])
}

function parseCaa(d) {
  const s = String(d).trim()
  const hex = /^\\#\s+(\d+)\s+([0-9a-f\s]+)$/i.exec(s)
  if (hex) {
    const b = Buffer.from(hex[2].replace(/\s/g, ''), 'hex')
    const tl = b[1]
    if (b.length !== Number(hex[1]) || b.length < 2 || !tl || 2 + tl > b.length) return { flags: -1, tag: '?', value: s }
    return { flags: b[0], tag: b.subarray(2, 2 + tl).toString('latin1'), value: b.subarray(2 + tl).toString('utf8') }
  }
  const m = /^(\d{1,3})\s+([A-Za-z0-9]+)\s+(?:"((?:[^"\\]|\\.)*)"|([^\s"]\S*))$/.exec(s)
  if (!m) return { flags: -1, tag: '?', value: s }
  return { flags: Number(m[1]), tag: m[2], value: m[3] != null ? m[3].replace(/\\(.)/g, '$1') : m[4] }
}

function publicDoh(o) {
  const doFetch = (o && o.fetch) || ((...a) => fetch(...a))
  const servers = ['https://cloudflare-dns.com/dns-query', 'https://dns.google/resolve']
  const ask = async (server, name, type) => {
    const res = await doFetch(server + '?name=' + encodeURIComponent(name) + '&type=' + type, { headers: { Accept: 'application/dns-json' }, signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error('answered ' + res.status)
    const j = await res.json()
    if (!j || (j.Status !== 0 && j.Status !== 3)) throw new Error('lookup failed (' + (j && j.Status) + ')')
    const code = { A: 1, AAAA: 28, CAA: 257 }[type]
    return (j.Answer || []).filter((a) => a.type === code).map((a) => a.data)
  }
  return {
    async caa(name) {
      const r = await Promise.allSettled(servers.map((s) => ask(s, name, 'CAA').then((l) => l.map(parseCaa))))
      return r.map((x) => (x.status === 'fulfilled' ? x.value : null))
    },
    async addresses(name) { const [a, aaaa] = await Promise.all([ask(servers[0], name, 'A'), ask(servers[0], name, 'AAAA')]); return { A: a, AAAA: aaaa } },
  }
}

function caaNone(domain, pcid) {
  return { [pcid + '.' + domain]: null, ['*.' + pcid + '.' + domain]: null }
}

async function caaReadBack(pub, want) {
  const seen = {}
  let ok = true
  let clean = true
  let wrong = false
  const wrongSets = new Set()
  for (const name of Object.keys(want)) {
    const ask = name.startsWith('*.') ? 'x' + crypto.randomBytes(6).toString('hex') + name.slice(1) : name
    const lists = await pub.caa(ask).catch(() => [null])
    seen[name] = lists
    let answered = false
    for (const one of lists) {
      if (!one) { ok = false; continue }
      answered = true
      if (want[name] === null ? one.length > 0 : !caaExact(one, want[name])) {
        ok = false
        wrong = true
        wrongSets.add(crypto.createHash('sha256').update(name + ' ' + JSON.stringify(one.map(caaKey).sort())).digest('hex').slice(0, 16))
      }
    }
    if (!answered) { ok = false; clean = false }
  }
  if (wrong) clean = false
  const show = Object.keys(want).map((n) => n + ': ' + JSON.stringify((seen[n] || []).map((one) => (one ? one.map(caaKey).sort() : 'no answer')))).join('; ')
  const sets = Object.keys(want).map((n) => n + ': ' + JSON.stringify([...new Set((seen[n] || []).filter(Boolean).map((one) => JSON.stringify(one.map(caaKey).sort())))].sort())).join('; ')
  return { ok, clean, wrong, seen, show, digest: crypto.createHash('sha256').update(sets).digest('hex').slice(0, 16), wrongSets: [...wrongSets].sort() }
}

module.exports = { caaWanted, caaNone, caaKey, caaExact, parseCaa, publicDoh, caaReadBack }
