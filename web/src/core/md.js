const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^`\s]*)[^`]*$/
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/
const RULE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/
const QUOTE = /^ {0,3}>\s?/
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+|$)(.*)$/
const TABLE_SEP = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/

const indentOf = (l) => /^\s*/.exec(l)[0].replace(/\t/g, '    ').length
const blank = (l) => !l || !l.trim()
const isTableStart = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && lines[i + 1].includes('|') &&
  lines[i + 1].includes('-') && TABLE_SEP.test(lines[i + 1])
const startsBlock = (lines, i) => FENCE.test(lines[i]) || HEADING.test(lines[i]) || RULE.test(lines[i]) || QUOTE.test(lines[i]) ||
  ITEM.test(lines[i]) || isTableStart(lines, i)

function dedent(l, n) {
  let i = 0
  let col = 0
  while (i < l.length && col < n && (l[i] === ' ' || l[i] === '\t')) { col += l[i] === '\t' ? 4 : 1; i++ }
  return l.slice(i)
}

function cells(row) {
  let r = row.trim()
  if (r.startsWith('|')) r = r.slice(1)
  if (r.endsWith('|') && !r.endsWith('\\|')) r = r.slice(0, -1)
  const out = []
  let cur = ''
  for (let i = 0; i < r.length; i++) {
    if (r[i] === '\\' && r[i + 1] === '|') { cur += '|'; i++ } else if (r[i] === '|') { out.push(cur.trim()); cur = '' } else cur += r[i]
  }
  out.push(cur.trim())
  return out
}

function blocks(lines) {
  const out = []
  let i = 0
  while (i < lines.length) {
    const l = lines[i]
    if (blank(l)) { i++; continue }
    let m
    if ((m = FENCE.exec(l))) {
      const mark = m[1]
      const body = []
      i++
      while (i < lines.length && !new RegExp('^ {0,3}' + mark[0] + '{' + mark.length + ',}\\s*$').test(lines[i])) body.push(lines[i++])
      i++
      out.push({ t: 'code', lang: m[2] || '', text: body.join('\n') })
      continue
    }
    if ((m = HEADING.exec(l))) { out.push({ t: 'h', level: m[1].length, inl: inline(m[2]) }); i++; continue }
    if (RULE.test(l)) { out.push({ t: 'hr' }); i++; continue }
    if (QUOTE.test(l)) {
      const body = []
      while (i < lines.length && QUOTE.test(lines[i])) body.push(lines[i++].replace(QUOTE, ''))
      out.push({ t: 'quote', blocks: blocks(body) })
      continue
    }
    if (isTableStart(lines, i)) {
      const head = cells(lines[i])
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'c' : /-+:$/.test(c) ? 'r' : ''))
      const rows = []
      i += 2
      while (i < lines.length && !blank(lines[i]) && lines[i].includes('|')) rows.push(cells(lines[i++]).map(inline))
      out.push({ t: 'table', head: head.map(inline), align, rows })
      continue
    }
    if ((m = ITEM.exec(l))) { i = list(lines, i, out); continue }
    const para = [l.trim()]
    i++
    while (i < lines.length && !blank(lines[i]) && !startsBlock(lines, i)) para.push(lines[i++].trim())
    out.push({ t: 'p', inl: inline(para.join('\n')) })
  }
  return out
}

function list(lines, i, out) {
  const first = ITEM.exec(lines[i])
  const base = indentOf(first[1])
  const ordered = /\d/.test(first[2])
  const kind = ordered ? first[2].slice(-1) : first[2]
  const node = { t: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items: [] }
  while (i < lines.length) {
    const m = ITEM.exec(lines[i])
    if (!m || indentOf(m[1]) !== base || (ordered ? !/\d/.test(m[2]) || m[2].slice(-1) !== kind : m[2] !== kind)) break
    const content = base + m[2].length + Math.max(1, Math.min(m[3].length, 4))
    const body = [m[4]]
    i++
    while (i < lines.length) {
      const l = lines[i]
      if (blank(l)) {
        let j = i
        while (j < lines.length && blank(lines[j])) j++
        if (j < lines.length && indentOf(lines[j]) >= content) { while (i < j) { body.push(''); i++ } continue }
        break
      }
      if (indentOf(l) > base) { body.push(dedent(l, content)); i++; continue }
      if (!startsBlock(lines, i) && !blank(lines[i - 1])) { body.push(l.trim()); i++; continue }
      break
    }
    let task = null
    const tm = /^\[([ xX])\]\s+/.exec(body[0])
    if (tm) { task = tm[1] !== ' '; body[0] = body[0].slice(tm[0].length) }
    node.items.push({ task, blocks: blocks(body) })
    let j = i
    while (j < lines.length && blank(lines[j])) j++
    const next = j < lines.length && ITEM.exec(lines[j])
    if (next && indentOf(next[1]) === base && j > i) i = j
  }
  out.push(node)
  return i
}

const PUNCT = /[\\`*_{}[\]()#+\-.!|~<>"']/
const URL_RE = /^https?:\/\/[^\s<>]*[^\s<>.,;:!?'")\]*_~]/

import { parsePath, pathAt } from './paths.js'
import { localLink, localLinkAt } from './local-links.js'

function safeHref(raw) {
  const h = String(raw || '').trim().replace(/^<|>$/g, '')
  try {
    const u = new URL(h)
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null
  } catch { return null }
}

function closer(s, d, from) {
  for (let j = from; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue }
    if (s[j] === '`') { const k = s.indexOf('`', j + 1); if (k === -1) return -1; j = k; continue }
    if (s.startsWith(d, j) && s[j - 1] !== ' ' && s[j - 1] !== '\n') {
      if (d.length === 1 && s[j + 1] === d) { j++; continue }
      if (d === '_' && /[A-Za-z0-9]/.test(s[j + 1] || '')) continue
      return j
    }
  }
  return -1
}

function inline(s) {
  const out = []
  let text = ''
  const flush = () => { if (text) { out.push({ t: 'text', v: text }); text = '' } }
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if ((s[i + 1] === ':' && /[A-Za-z]/.test(c)) || (c === '/' && /[A-Za-z]/.test(s[i + 1] || '')) || (c === '~' && s[i + 1] === '/')) {
      const p = pathAt(s, i)
      if (p) { flush(); out.push({ t: 'file', path: p.path, line: p.line, col: p.col, c: [{ t: 'text', v: s.slice(i, p.end) }] }); i = p.end; continue }
    }
    if (c === '\\' && PUNCT.test(s[i + 1] || '')) { text += s[i + 1]; i += 2; continue }
    if (c === '\n') { flush(); out.push({ t: 'br' }); i++; continue }
    if (c === '`') {
      const run = /^`+/.exec(s.slice(i))[0]
      const j = s.indexOf(run, i + run.length)
      if (j !== -1) {
        let v = s.slice(i + run.length, j).replace(/\n/g, ' ')
        if (v.length > 1 && v[0] === ' ' && v[v.length - 1] === ' ') v = v.slice(1, -1)
        flush()
        const fp = parsePath(v)
        const local = fp ? null : localLink(v)
        out.push(fp ? { t: 'file', ...fp, c: [{ t: 'code', v }] } : local ? { t: 'a', href: local.url, c: [{ t: 'code', v }] } : { t: 'code', v })
        i = j + run.length; continue
      }
      text += run; i += run.length; continue
    }
    if ((c === '*' || c === '_' || c === '~') && s[i + 1] === c && s[i + 2] && s[i + 2] !== ' ' && (c !== '_' || !/[A-Za-z0-9]/.test(s[i - 1] || ''))) {
      const d = c + c
      const j = closer(s, d, i + 2)
      if (j > i + 2) { flush(); out.push({ t: c === '~' ? 's' : 'b', c: inline(s.slice(i + 2, j)) }); i = j + 2; continue }
    }
    if ((c === '*' || c === '_') && s[i + 1] && s[i + 1] !== ' ' && s[i + 1] !== c && (c !== '_' || !/[A-Za-z0-9]/.test(s[i - 1] || ''))) {
      const j = closer(s, c, i + 1)
      if (j > i + 1) { flush(); out.push({ t: 'i', c: inline(s.slice(i + 1, j)) }); i = j + 1; continue }
    }
    if (c === '[') {
      const close = s.indexOf('](', i + 1)
      if (close !== -1 && !s.slice(i + 1, close).includes('\n')) {
        let depth = 1
        let k = close + 2
        for (; k < s.length && depth; k++) { if (s[k] === '(') depth++; else if (s[k] === ')') depth-- }
        if (!depth) {
          const target = s.slice(close + 2, k - 1).trim().replace(/\s+"[^"]*"$/, '')
          const href = safeHref(target)
          const fp = href ? null : parsePath(target)
          const label = inline(s.slice(i + 1, close))
          flush()
          out.push(href ? { t: 'a', href, c: label } : fp ? { t: 'file', ...fp, c: label } : { t: 'span', c: label })
          i = k
          continue
        }
      }
    }
    if ((c === 'l' || c === '1') && !/[A-Za-z0-9]/.test(s[i - 1] || '')) {
      const l = localLinkAt(s, i)
      if (l) { flush(); out.push({ t: 'a', href: l.url, c: [{ t: 'text', v: s.slice(i, l.end) }] }); i = l.end; continue }
    }
    if (c === 'h' && !/[A-Za-z0-9]/.test(s[i - 1] || '')) {
      const m = URL_RE.exec(s.slice(i))
      if (m) {
        const href = safeHref(m[0])
        if (href) { flush(); out.push({ t: 'a', href, c: [{ t: 'text', v: m[0] }] }); i += m[0].length; continue }
      }
    }
    text += c
    i++
  }
  flush()
  return out
}

function parse(src) {
  return blocks(String(src == null ? '' : src).replace(/\r\n?/g, '\n').split('\n'))
}

let FILES = false
const TAGS = { b: 'strong', i: 'em', s: 'del', code: 'code', span: 'span' }

function renderInline(doc, nodes, into) {
  for (const n of nodes) {
    if (n.t === 'text') into.append(doc.createTextNode(n.v))
    else if (n.t === 'br') into.append(doc.createElement('br'))
    else if (n.t === 'file') {
      if (!FILES) renderInline(doc, n.c, into)
      else {
        const e = doc.createElement('a')
        e.className = 'file-path'
        e.setAttribute('role', 'button')
        e.setAttribute('tabindex', '0')
        e.setAttribute('data-file-path', n.path)
        if (n.line) e.setAttribute('data-file-line', String(n.line))
        renderInline(doc, n.c, e)
        into.append(e)
      }
    } else if (n.t === 'code') { const e = doc.createElement('code'); e.textContent = n.v; into.append(e) }
    else if (n.t === 'a') {
      const e = doc.createElement('a')
      e.setAttribute('href', n.href)
      e.setAttribute('target', '_blank')
      e.setAttribute('rel', 'noopener noreferrer')
      renderInline(doc, n.c, e)
      into.append(e)
    } else if (TAGS[n.t]) { const e = doc.createElement(TAGS[n.t]); renderInline(doc, n.c, e); into.append(e) }
  }
  return into
}

function renderBlocks(doc, list, into, tight) {
  for (const b of list) {
    let e
    if (b.t === 'p') {
      if (tight) { tight = false; renderInline(doc, b.inl, into); continue }
      e = renderInline(doc, b.inl, doc.createElement('p'))
    } else if (b.t === 'h') e = renderInline(doc, b.inl, doc.createElement(b.level === 1 ? 'h3' : b.level === 2 ? 'h4' : 'h5'))
    else if (b.t === 'hr') e = doc.createElement('hr')
    else if (b.t === 'code') {
      e = doc.createElement('pre')
      if (b.lang) e.setAttribute('data-lang', b.lang)
      const c = doc.createElement('code')
      c.textContent = b.text
      e.append(c)
    } else if (b.t === 'quote') e = renderBlocks(doc, b.blocks, doc.createElement('blockquote'))
    else if (b.t === 'list') {
      e = doc.createElement(b.ordered ? 'ol' : 'ul')
      if (b.ordered && b.start !== 1) e.setAttribute('start', String(b.start))
      for (const it of b.items) {
        const li = doc.createElement('li')
        if (it.task !== null) { li.className = 'task'; li.append(doc.createTextNode(it.task ? '☑ ' : '☐ ')) }
        renderBlocks(doc, it.blocks, li, it.blocks.length > 0 && it.blocks[0].t === 'p')
        e.append(li)
      }
    } else if (b.t === 'table') {
      e = doc.createElement('div')
      e.className = 'tbl'
      const table = doc.createElement('table')
      const thead = doc.createElement('thead')
      const hr = doc.createElement('tr')
      b.head.forEach((c, k) => { const th = renderInline(doc, c, doc.createElement('th')); if (b.align[k]) th.className = 'al-' + b.align[k]; hr.append(th) })
      thead.append(hr)
      const tbody = doc.createElement('tbody')
      for (const row of b.rows) {
        const tr = doc.createElement('tr')
        b.head.forEach((_, k) => { const td = renderInline(doc, row[k] || [], doc.createElement('td')); if (b.align[k]) td.className = 'al-' + b.align[k]; tr.append(td) })
        tbody.append(tr)
      }
      table.append(thead, tbody)
      e.append(table)
    }
    if (e) into.append(e)
    tight = false
  }
  return into
}

function render(src, doc, opts) {
  const d = doc || globalThis.document
  FILES = !!(opts && opts.files)
  try { return renderBlocks(d, parse(src), d.createDocumentFragment()) } finally { FILES = false }
}

export { parse, inline, render, safeHref }
