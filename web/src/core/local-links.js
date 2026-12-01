const HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const ADDRESS = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?(?:[/?#][^\s<>"'`]*)?/gi
const BEFORE_BAD = /[A-Za-z0-9_@.\\/:%+-]/

let PC_NAMES = new Set()
let NAMED = null

export function setPcNames(pcName) {
  const names = new Set()
  const add = (n) => {
    const v = String(n ?? '').trim().toLowerCase().replace(/\.$/, '')
    if (v && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(v) && !HOSTS.has(v)) names.add(v)
  }
  if (pcName && typeof pcName === 'object') {
    add(pcName.host)
    if (typeof pcName.tailnet === 'string' && pcName.tailnet) {
      add(pcName.tailnet)
      add(pcName.tailnet.split('.')[0])
    }
  }
  PC_NAMES = names
  const esc = [...names].sort((a, b) => b.length - a.length).map((n) => n.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&'))
  NAMED = esc.length ? new RegExp('https?:\\/\\/(?:' + esc.join('|') + ')(?![a-z0-9_-]|\\.[a-z0-9])(?::\\d{1,5})?(?:[/?#][^\\s<>"\'`]*)?', 'gi') : null
}

const isPcName = (host) => PC_NAMES.has(String(host).toLowerCase())

export function localLink(raw) {
  let t = String(raw ?? '').trim().replace(/^<|>$/g, '')
  if (!/^https?:\/\//i.test(t)) {
    if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})(?:[/?#]|$)/i.test(t)) return null
    t = 'http://' + t
  }
  let u
  try {
    u = new URL(t)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  const written = /^https?:\/\/(\[[^\]]*\]|[^/?#:@\\]*)/i.exec(t)
  if (!written) return null
  const named = !HOSTS.has(written[1].toLowerCase())
  if (named ? !(/^https?:\/\//i.test(String(raw ?? '').trim().replace(/^</, '')) && isPcName(written[1]) && isPcName(u.hostname)) : !HOSTS.has(u.hostname)) return null
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80
  if (!(port >= 1 && port <= 65535)) return null
  return { port, url: u.href }
}

function trimEnd(s) {
  for (;;) {
    const c = s[s.length - 1]
    if (!c) return s
    if (',;:!?.\'">*_~'.includes(c)) s = s.slice(0, -1)
    else if (c === ')' && s.split('(').length - 1 < s.split(')').length - 1) s = s.slice(0, -1)
    else if (c === ']' && !s.includes('[::1]') && s.split('[').length - 1 < s.split(']').length - 1) s = s.slice(0, -1)
    else return s
  }
}

export function localLinkAt(text, at) {
  const s = String(text ?? '')
  if (at > 0 && BEFORE_BAD.test(s[at - 1])) return null
  ADDRESS.lastIndex = at
  let m = ADDRESS.exec(s)
  if ((!m || m.index !== at) && NAMED) {
    NAMED.lastIndex = at
    m = NAMED.exec(s)
  }
  if (!m || m.index !== at) return null
  const raw = trimEnd(m[0])
  const found = localLink(raw)
  return found ? { start: at, end: at + raw.length, ...found } : null
}

export function findLocalLinks(text) {
  const s = String(text ?? '')
  const out = []
  const re = /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])/gi
  let m
  while ((m = re.exec(s))) {
    const l = localLinkAt(s, m.index)
    if (!l) continue
    out.push(l)
    re.lastIndex = l.end
  }
  if (NAMED) {
    const named = new RegExp(NAMED.source, 'gi')
    while ((m = named.exec(s))) {
      if (out.some((o) => m.index >= o.start && m.index < o.end)) continue
      const l = localLinkAt(s, m.index)
      if (!l) continue
      out.push(l)
      named.lastIndex = l.end
    }
    out.sort((a, b) => a.start - b.start)
  }
  return out
}

export function pathOfLink(url) {
  try {
    const u = new URL(url)
    const p = u.pathname + u.search + u.hash
    return p === '/' ? '' : p
  } catch {
    return ''
  }
}
