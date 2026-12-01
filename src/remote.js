const crypto = require('crypto')
const { EventEmitter } = require('events')

const { permissionDetail, toolSummary } = require('./sessions')
const forms = require('./questions')

const MAX_WAIT_MS = 30 * 60 * 1000
const AWAY_WAIT_MS = 10 * 60 * 1000
const NEEDS_TYPES = ['idle_prompt', 'permission_prompt', 'agent_needs_input', 'elicitation_dialog', 'elicitation_url_dialog']
const AT_THE_PC = 'Asking you a question at the PC'

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t }

function titleFor(name, input) {
  const what = toolSummary(name, input)
  if (name === 'Bash' || name === 'PowerShell') return 'Claude wants to run a command'
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) && what) return 'Claude wants to change ' + what.split(/[\\/]/).pop()
  return 'Claude wants to use ' + name + (what ? ': ' + what : '')
}

function replyFor(via, decision) {
  if (via !== 'pretooluse') return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } }
  const out = { hookEventName: 'PreToolUse', permissionDecision: decision.behavior === 'allow' ? 'allow' : 'deny' }
  if (decision.updatedInput) out.updatedInput = decision.updatedInput
  if (decision.message) out.permissionDecisionReason = decision.message
  return { hookSpecificOutput: out }
}

class Remote extends EventEmitter {
  constructor(opts) {
    super()
    const o = opts || {}
    this.questions = new Map()
    this.needs = new Map()
    this.awayWaitMs = o.awayWaitMs || AWAY_WAIT_MS
    this.away = false
  }

  setAway(on) {
    if (this.away === !!on) return
    this.away = !!on
    if (!this.away) for (const q of [...this.questions.values()]) if (q.via === 'pretooluse') this.settle(q.reqId, null, 'released')
    this.emit('away', this.away)
    this.emit('changed')
  }

  atThePc(sessionId) {
    this.needs.set('c:' + sessionId, { message: AT_THE_PC, type: 'question', at: Date.now() })
    this.emit('changed')
  }

  pendingFor(chatId) {
    return [...this.questions.values()].filter((q) => q.chatId === chatId).map((q) => q.event)
  }

  waitingChats() { return new Set([...this.questions.values()].map((q) => q.chatId)) }

  pendingPermissions() {
    return [...this.questions.values()].filter((q) => q.via === 'permission' && q.event.kind === 'permission')
      .map((q) => ({ reqId: q.reqId, chatId: q.chatId, tool: q.event.tool, input: q.input }))
  }

  waitingKind(chatId) {
    let kind = null
    for (const q of this.questions.values()) if (q.chatId === chatId) kind = kind === 'questions' ? kind : q.event.kind
    return kind
  }

  ask(body, reply, onGone, via) {
    const chatId = 'c:' + body.session_id
    const reqId = crypto.randomUUID()
    const name = String(body.tool_name || 'a tool')
    const input = body.tool_input && typeof body.tool_input === 'object' ? body.tool_input : {}
    const held = via === 'pretooluse'
    const event = forms.isForm(name, input)
      ? { kind: 'questions', reqId, questions: forms.forPhone(input), at: Date.now() }
      : { kind: 'permission', reqId, tool: name, title: clip(titleFor(name, input), 300), detail: permissionDetail(name, input), at: Date.now() }
    if (held) event.until = Date.now() + this.awayWaitMs
    const q = { reqId, chatId, event, input, via: held ? 'pretooluse' : 'permission', reply, timer: null }
    q.timer = held
      ? setTimeout(() => this.settle(reqId, null, 'released'), this.awayWaitMs)
      : setTimeout(() => this.settle(reqId, null, 'expired'), MAX_WAIT_MS)
    this.questions.set(reqId, q)
    onGone(() => this.settle(reqId, null, held ? 'stopped' : 'elsewhere'))
    this.emit('event', chatId, event)
    this.emit('changed')
    return reqId
  }

  answer(chatId, reqId, allow) {
    const q = this.questions.get(reqId)
    if (!q || q.chatId !== chatId) return false
    if (allow && q.event.kind === 'questions') return false
    this.settle(reqId, allow
      ? { behavior: 'allow' }
      : { behavior: 'deny', message: q.event.kind === 'questions' ? 'The user chose not to answer, from their phone.' : 'The user turned this down from their phone.' },
    allow ? 'allowed' : 'denied')
    return true
  }

  answerForm(chatId, reqId, answers, notes) {
    const q = this.questions.get(reqId)
    if (!q || q.chatId !== chatId || q.event.kind !== 'questions') return false
    const a = forms.answer(q.input, answers, notes)
    if (!a) return false
    this.settle(reqId, a.decision, 'answered', a.shown)
    return true
  }

  settle(reqId, decision, how, shown) {
    const q = this.questions.get(reqId)
    if (!q) return
    this.questions.delete(reqId)
    clearTimeout(q.timer)
    if (how !== 'elsewhere' && how !== 'stopped') {
      try { q.reply(decision ? replyFor(q.via, decision) : null) } catch {  }
    }
    if (how === 'released') this.needs.set(q.chatId, { message: AT_THE_PC, type: 'question', at: Date.now() })
    this.emit('settled:' + reqId, how)
    this.emit('event', q.chatId, Object.assign({ kind: 'answer', reqId, allow: !!decision && decision.behavior === 'allow', how }, shown || {}))
    this.emit('changed')
  }

  notify(body) {
    const type = String(body.notification_type || '')
    if (!NEEDS_TYPES.includes(type) || typeof body.session_id !== 'string') return
    const need = { message: clip(body.message || 'Claude needs you', 200), type, at: Date.now() }
    this.needs.set('c:' + body.session_id, need)
    this.emit('needs', 'c:' + body.session_id, need)
    this.emit('changed')
  }

  clearNeeds(chatId, since) {
    const n = this.needs.get(chatId)
    if (n && since > n.at + 1000) { this.needs.delete(chatId); return true }
    return false
  }

  closeAll() { for (const reqId of [...this.questions.keys()]) this.settle(reqId, null, 'expired') }
}

module.exports = { Remote, titleFor, replyFor, NEEDS_TYPES, AT_THE_PC }
