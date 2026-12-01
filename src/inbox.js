const fs = require('fs')
const os = require('os')
const path = require('path')

const SENDER_NAME = 'Awaydesk'
const FORMER_NAMES = ['Remote CC Hub', 'Claude Hub']
const FORMER_NAME = 'Claude Hub'
const SENDER_NAMES = [SENDER_NAME, ...FORMER_NAMES]
const markFor = (name) => 'Typed by the user on their phone and sent through ' + name + ', their own app on this PC.'
const scheduledMarkFor = (name) => 'Scheduled earlier by the user on their phone, and sent at the time they picked by ' + name + ', their own app on this PC.'
const MARK = markFor(SENDER_NAME)
const SCHEDULED_MARK = scheduledMarkFor(SENDER_NAME)
const MARKS = SENDER_NAMES.flatMap((n) => [markFor(n), scheduledMarkFor(n)])
const OLD_MARK = 'Typed by the user on their phone, sent through Claude Hub (their own app on this PC):'
const SEND_TIMEOUT_MS = 90 * 1000
const MAX_TEXT = 20000
const TOOLS = ['ListAgents', 'SendMessage']

function messageFor(text, scheduled) { return String(text).trim() + '\n\n(' + (scheduled ? SCHEDULED_MARK : MARK) + ')' }

function textOf(body) {
  const b = String(body || '').trim()
  for (const m of MARKS) {
    const end = '(' + m + ')'
    if (b.endsWith(end)) return b.slice(0, -end.length).trim()
  }
  const i = b.indexOf(OLD_MARK)
  return i === -1 ? null : b.slice(i + OLD_MARK.length).trim()
}

const isSender = (name) => SENDER_NAMES.includes(name)

const canReceive = (permissionMode) => permissionMode !== 'bypassPermissions'

function senderPrompt(to, message) {
  return 'Use the SendMessage tool once: send the text between <message> and </message>, exactly as written, ' +
    'to the session named "' + String(to).replace(/["\r\n]/g, '') + '". Then stop.\n<message>\n' + message + '\n</message>'
}

async function send(opts) {
  const o = opts || {}
  const text = String(o.text || '').trim()
  if (!text) return { ok: false, reason: 'there was nothing to send' }
  if (text.length > MAX_TEXT) return { ok: false, reason: 'the message is too long to send this way' }
  if (o.claude && !o.claude.found) return { ok: false, reason: o.claude.sentence }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-send-'))
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), o.timeoutMs || SEND_TIMEOUT_MS)
  let said = ''
  let failed = null
  let sends = 0
  const to = String(o.to || '').replace(/["\r\n]/g, '')
  const message = messageFor(text, o.scheduled === true)
  try {
    const q = o.queryFn({
      prompt: senderPrompt(to, message),
      options: {
        cwd: dir, env: o.env, model: 'haiku', abortController: ac, permissionMode: 'default',
        tools: TOOLS, allowedTools: ['ListAgents'], maxTurns: 4,
        persistSession: false, strictMcpConfig: true,
        settings: { disableAllHooks: true },
        extraArgs: { name: SENDER_NAME },
        ...(o.claude && o.claude.path ? { pathToClaudeCodeExecutable: o.claude.path } : {}),
        canUseTool: async (name, input) => {
          if (name === 'ListAgents') return { behavior: 'allow', updatedInput: input }
          if (name !== 'SendMessage') return { behavior: 'deny', message: 'Only SendMessage is needed here.' }
          const target = String((input && input.to) || '')
          if (target !== to && !target.startsWith(to + ' [')) return { behavior: 'deny', message: 'Send it to the session named "' + to + '" only.' }
          if (sends++) return { behavior: 'deny', message: 'It has been sent once already. Stop now.' }
          return { behavior: 'allow', updatedInput: { to: target, message } }
        },
      },
    })
    for await (const m of q) {
      if (m.type === 'system' && m.subtype === 'init' && o.onSession) o.onSession(m.session_id)
      if (m.type === 'user' && m.message && Array.isArray(m.message.content)) {
        for (const b of m.message.content) {
          if (b && b.type === 'tool_result' && b.is_error) failed = typeof b.content === 'string' ? b.content : JSON.stringify(b.content)
        }
      }
      if (m.type === 'result') { said = String(m.result || ''); if (m.is_error) failed = failed || said || m.subtype; break }
    }
  } catch (e) {
    failed = ac.signal.aborted ? 'it took too long' : (e && e.message) || String(e)
  } finally {
    clearTimeout(timer)
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch {  }
  }
  const maybe = sends > 0
  if (failed) return { ok: false, maybe, reason: String(failed).slice(0, 200) }
  if (/not sent|couldn.t|could not|no (such )?session|failed|unable/i.test(said)) return { ok: false, maybe, reason: said.slice(0, 200) }
  return { ok: true }
}

module.exports = { send, messageFor, textOf, canReceive, isSender, senderPrompt, SENDER_NAME, FORMER_NAME, FORMER_NAMES, SENDER_NAMES, MARK, SCHEDULED_MARK, MARKS, markFor, scheduledMarkFor, OLD_MARK, MAX_TEXT }
