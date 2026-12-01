const API = 'https://api.cloudflare.com/client/v4'

class DnsError extends Error {
  constructor(message) { super(message); this.code = 'dns' }
}

function sameValue(type, a, b) {
  if (type === 'CAA') return Number(a.flags) === Number(b.flags) && String(a.tag) === String(b.tag) && String(a.value) === String(b.value)
  if (type === 'TXT') return unquote(a) === unquote(b)
  return String(a).toLowerCase() === String(b).toLowerCase()
}
const unquote = (s) => { const t = String(s); return t.length >= 2 && t[0] === '"' && t[t.length - 1] === '"' ? t.slice(1, -1) : t }

function zoneCandidates(domain) {
  const labels = String(domain || '').toLowerCase().replace(/\.$/, '').split('.').filter(Boolean)
  const out = []
  for (let i = 0; i + 2 <= labels.length; i++) out.push(labels.slice(i).join('.'))
  return out
}

function cloudflare(o) {
  const doFetch = o.fetch || ((...a) => fetch(...a))
  const token = () => (typeof o.readToken === 'function' ? o.readToken() : o.token)
  let zoneId = o.zoneId || null

  async function call(method, pathname, body, what) {
    let res
    try {
      res = await doFetch(API + pathname, {
        method, headers: { Authorization: 'Bearer ' + token(), 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000),
      })
    } catch (e) {
      const code = (e && e.cause && e.cause.code) || (e && e.name) || 'network'
      throw new DnsError('Could not reach Cloudflare while ' + what + ' (' + String(code).slice(0, 40) + ').')
    }
    let j = null
    try { j = await res.json() } catch {  }
    if (!res.ok || !j || j.success !== true) {
      const codes = j && Array.isArray(j.errors) ? j.errors.map((e) => Number(e && e.code)).filter(Number.isFinite).slice(0, 3) : []
      const hint = res.status === 401 || res.status === 403 ? ' The DNS token may be wrong, or not allowed to edit this zone.' : ''
      throw new DnsError('Cloudflare answered ' + res.status + (codes.length ? ' (error ' + codes.join(', ') + ')' : '') + ' while ' + what + '.' + hint)
    }
    return j.result
  }

  async function zone() {
    if (zoneId) return zoneId
    if (!o.domain) throw new DnsError('No zone given.')
    for (const name of zoneCandidates(o.domain)) {
      const r = await call('GET', '/zones?name=' + encodeURIComponent(name), null, 'looking up the zone')
      const z = Array.isArray(r) ? r.find((x) => x && typeof x.id === 'string' && String(x.name || name).toLowerCase() === name) : null
      if (z) { zoneId = z.id; return zoneId }
    }
    throw new DnsError('Cloudflare has no zone for ' + o.domain + ' (or a name above it) that this token can see.')
  }

  const fromApi = (r) => ({ id: r.id, type: r.type, name: String(r.name).toLowerCase(), proxied: !!r.proxied, value: r.type === 'CAA' ? { flags: Number(r.data && r.data.flags) || 0, tag: r.data && r.data.tag, value: r.data && r.data.value } : r.type === 'TXT' ? unquote(r.content) : r.content })
  const toApi = (name, type, value) => (type === 'CAA'
    ? { type, name, data: { flags: Number(value.flags) || 0, tag: value.tag, value: value.value }, ttl: 1 }
    : Object.assign({ type, name, content: value, ttl: type === 'TXT' ? 60 : 1 }, type === 'A' || type === 'AAAA' ? { proxied: false } : {}))

  async function list(name, type) {
    const z = await zone()
    const r = await call('GET', '/zones/' + z + '/dns_records?per_page=100&name=' + encodeURIComponent(name) + (type ? '&type=' + type : ''), null, 'reading ' + (type || '') + ' records for ' + name)
    return (Array.isArray(r) ? r : []).map(fromApi).filter((x) => x.name === name.toLowerCase() && (!type || x.type === type))
  }
  async function add(name, type, value) {
    const z = await zone()
    await call('POST', '/zones/' + z + '/dns_records', toApi(name, type, value), 'adding a ' + type + ' record for ' + name)
  }
  async function del(rec) {
    const z = await zone()
    await call('DELETE', '/zones/' + z + '/dns_records/' + encodeURIComponent(rec.id), null, 'removing a ' + rec.type + ' record for ' + rec.name)
  }

  return {
    provider: 'cloudflare',
    zoneId: zone,
    list,
    async createTxt(name, value) { await add(name, 'TXT', value) },
    async removeTxt(name, value) {
      for (const r of await list(name, 'TXT')) if (sameValue('TXT', r.value, value)) await del(r)
    },
    async replace(name, type, values) {
      const have = await list(name, type)
      for (const r of have) if (!values.some((v) => sameValue(type, r.value, v)) || (type === 'A' || type === 'AAAA') && r.proxied) await del(r)
      const kept = await list(name, type)
      for (const v of values) if (!kept.some((r) => sameValue(type, r.value, v))) await add(name, type, v)
    },
    async remove(name, type) { for (const r of await list(name, type)) await del(r) },
    async removeValues(name, type, values) { for (const r of await list(name, type)) if (values.some((v) => sameValue(type, r.value, v))) await del(r) },
  }
}

module.exports = { cloudflare, DnsError, sameValue, zoneCandidates }
