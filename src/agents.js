const fs = require('fs')
const path = require('path')

const { toolSummary } = require('./sessions')

const LISTED_MS = 60 * 60 * 1000
const QUIET_MS = 30 * 60 * 1000
const WARM_MS = 2 * 60 * 60 * 1000
const FULL_CHECK_MS = 60 * 1000
const TAIL_BYTES = 64 * 1024
const LONG_TAIL_BYTES = 2 * 1024 * 1024
const AGENT_ID = /^[a-z0-9]{6,40}$/
const FILE = /^agent-([a-z0-9]{6,40})\.jsonl$/

function readTail(file, size, bytes) {
  const length = Math.min(size, bytes)
  const fd = fs.openSync(file, 'r')
  try {
    const buf = Buffer.alloc(length)
    const n = fs.readSync(fd, buf, 0, length, size - length)
    return buf.toString('utf8', 0, n)
  } finally { fs.closeSync(fd) }
}

function stateOf(text) {
  const recs = []
  for (const l of text.split('\n')) {
    if (!l || l[0] !== '{') continue
    try { recs.push(JSON.parse(l)) } catch {  }
  }
  const turns = recs.filter((r) => r && (r.type === 'assistant' || r.type === 'user') && r.message)
  const last = turns[turns.length - 1]
  if (!last) return null
  if (last.type === 'user' && last.toolEndsTurn) return { finished: true, activity: null }
  const lastAssistant = [...turns].reverse().find((r) => r.type === 'assistant')
  const blocks = (lastAssistant && Array.isArray(lastAssistant.message.content)) ? lastAssistant.message.content : []
  const tool = [...blocks].reverse().find((b) => b && b.type === 'tool_use')
  if (tool && tool.name === 'SubagentHandback') return { finished: true, activity: null }
  if (last.type === 'assistant' && last.message.stop_reason === 'end_turn' && !tool) return { finished: true, activity: null }
  if (last.type === 'assistant' && tool) {
    const what = toolSummary(tool.name, tool.input)
    return { finished: false, activity: tool.name + (what ? ' ' + what : '') }
  }
  return { finished: false, activity: 'Thinking' }
}

class Agents {
  constructor() {
    this.files = new Map()
    this.checkedAt = new Map()
  }

  folderOf(transcript, sessionId) {
    return path.join(path.dirname(transcript), sessionId, 'subagents')
  }

  find(transcript, sessionId, ref, alive) {
    if (typeof ref !== 'string') return null
    const dir = this.folderOf(transcript, sessionId)
    let file = null
    if (ref.startsWith('t:')) {
      const toolUseId = ref.slice(2)
      if (!this.checkedAt.has(dir)) this.list(transcript, sessionId, alive)
      for (const [f, a] of this.files) if (path.dirname(f) === dir && a.meta.toolUseId === toolUseId) { file = f; break }
    } else if (AGENT_ID.test(ref)) {
      const f = path.join(dir, 'agent-' + ref + '.jsonl')
      if (fs.existsSync(f)) file = f
    }
    const a = file && this.look(file, this.files.get(file), true, Date.now())
    return a ? { file, agent: this.summary(FILE.exec(path.basename(file))[1], a, alive, Date.now()) } : null
  }

  list(transcript, sessionId, alive, now) {
    const t = now || Date.now()
    const dir = this.folderOf(transcript, sessionId)
    let names
    try { names = fs.readdirSync(dir) } catch { return [] }
    const full = t - (this.checkedAt.get(dir) || 0) > FULL_CHECK_MS
    if (full) this.checkedAt.set(dir, t)
    const out = []
    for (const name of names) {
      const m = FILE.exec(name)
      if (!m) continue
      const file = path.join(dir, name)
      const known = this.files.get(file)
      if (known && !full && t - known.mtimeMs > WARM_MS) continue
      const a = this.look(file, known, false, t)
      if (!a) continue
      const agent = this.summary(m[1], a, alive, t)
      if (agent.status === 'running' || t - a.mtimeMs <= LISTED_MS) out.push(agent)
    }
    return out.sort((x, y) => y.startedAt - x.startedAt)
  }

  summary(id, a, alive, now) {
    const meta = a.meta
    const state = a.state || { finished: false, activity: null }
    const running = !!alive && !state.finished && now - a.mtimeMs < QUIET_MS
    return {
      id,
      description: typeof meta.description === 'string' && meta.description ? meta.description : 'Agent',
      type: meta.agentType || null,
      model: meta.model || null,
      effort: meta.effort || null,
      background: meta.requestShape === 'background',
      parentId: typeof meta.parentAgentId === 'string' ? meta.parentAgentId : null,
      toolUseId: typeof meta.toolUseId === 'string' ? meta.toolUseId : null,
      status: running ? 'running' : state.finished ? 'done' : 'stopped',
      activity: running ? state.activity : null,
      startedAt: a.startedAt,
      updatedAt: a.mtimeMs,
    }
  }

  look(file, known, needState, now) {
    let st
    try { st = fs.statSync(file) } catch { return null }
    const old = now - st.mtimeMs > Math.max(QUIET_MS, LISTED_MS)
    if (known && known.size === st.size && known.mtimeMs === st.mtimeMs && (known.state || !needState)) return known
    let meta = known && known.meta
    if (!meta) {
      try { meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')) } catch { meta = {} }
    }
    let state = null
    if (needState || !old) {
      try { state = stateOf(readTail(file, st.size, TAIL_BYTES)) || stateOf(readTail(file, st.size, LONG_TAIL_BYTES)) } catch {  }
    }
    const a = { mtimeMs: st.mtimeMs, size: st.size, startedAt: st.birthtimeMs || st.ctimeMs, meta, state }
    this.files.set(file, a)
    return a
  }
}

module.exports = { Agents, stateOf, LISTED_MS, QUIET_MS }
