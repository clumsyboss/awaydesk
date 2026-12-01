const fs = require('fs')
const os = require('os')
const path = require('path')

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-hub-demo-'))
process.env.HOME = HOME
process.env.USERPROFILE = HOME
process.env.CLAUDE_HUB_HOME = path.join(HOME, '.claude-hub')
process.env.CLAUDE_HUB_WEB = process.env.CLAUDE_HUB_WEB || path.join(__dirname, '..', 'web', 'dist')

const { createServer } = require('../src/server')
const { Hub } = require('../src/sessions')
const { Accounts } = require('../src/accounts')
const { Push } = require('../src/push')
const { installFakeSwitcher } = require('./fake-switcher')

const PORT = Number(process.argv[2]) || 7451
const TOKEN = 'd'.repeat(64)
const HOUR = 3600 * 1000
const MIN = 60 * 1000
const now = Date.now()
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }

installFakeSwitcher(HOME)
const sw = path.join(HOME, '.claude-switcher')
const accountsList = [['work', 'Work', 'blue', 'uuid-work', [92, now + 1 * HOUR + 52 * MIN + 10 * 1000], [61, now + 2 * 24 * HOUR + 3 * HOUR]],
  ['personal', 'Personal', 'green', 'uuid-personal', [8, now + 4 * HOUR], [22, now + 5 * 24 * HOUR]],
  ['side', 'Side project', 'purple', 'uuid-side', [100, now + 3 * HOUR + 20 * MIN], [47, now + 3 * 24 * HOUR]]]
for (const [name, label, color, id, session, weekly] of accountsList) {
  write(path.join(sw, 'profiles', name + '.enc'), 'not read')
  write(path.join(sw, 'profiles', name + '.meta.json'), { email: name + '@example.com', accountUuid: id, plan: 'Max 5x', loginExpiresAt: now + 20 * 24 * HOUR })
  write(path.join(sw, 'usage', id + '.json'), { fetchedAtMs: now, utilization: { limits: [
    { kind: 'session', percent: session[0], resets_at: new Date(session[1]).toISOString() },
    { kind: 'weekly_all', percent: weekly[0], resets_at: new Date(weekly[1]).toISOString() }] } })
}
write(path.join(sw, 'registry.json'), { accounts: accountsList.map(([name, label]) => ({ name, label })), display: Object.fromEntries(accountsList.map(([name, , color]) => [name, { color }])), liveLog: [{ name: 'work', at: now - 5 * HOUR }] })
write(path.join(HOME, '.claude.json'), { oauthAccount: { emailAddress: 'work@example.com', accountUuid: 'uuid-work' } })

const chatsDir = path.join(HOME, 'chats')
const stopFile = (id) => {
  const f = path.join(chatsDir, id + '.jsonl')
  write(f, [{ type: 'user', uuid: 'u1', message: { content: 'go' } },
    { type: 'assistant', uuid: 'a1', isApiErrorMessage: true, error: 'rate_limit', message: { content: [{ type: 'text', text: 'You\'ve hit your session limit' }] } }].map((l) => JSON.stringify(l)).join('\n') + '\n')
  return f
}
const chat = (n, id, title, status, account, ago) => ({ id: 'c:' + id, sessionId: id, name: n, title, cwd: path.join(HOME, 'code', n), status, source: 'VS Code', account, updatedAt: now - ago * MIN, file: null, inbox: true })
const ID = (n) => String(n).repeat(8) + '-1111-4222-8333-444444444444'
const chats = [
  chat('shop', ID(1), 'Fix login page', 'idle', 'Work', 12),
  chat('reports', ID(2), 'Weekly report for the board, with the numbers from every region and a summary of what changed since last quarter', 'idle', 'Work', 35),
  chat('billing', ID(3), 'Refactor billing module', 'idle', 'Work', 50),
  chat('site', ID(4), 'Write the launch email', 'working', 'Personal', 1),
  chat('app', ID(5), 'Tidy the settings screen', 'idle', 'Personal', 190),
]
write(path.join(sw, 'autocontinue.json'), { keepAlive: {}, early: {}, stops: {
  s1: { id: 's1', chat: ID(1), file: stopFile(ID(1)), title: 'Fix login page', account: 'work', kind: 'session', resetAt: accountsList[0][4][1], state: 'waiting', at: now - 10 * MIN },
  s2: { id: 's2', chat: ID(2), file: stopFile(ID(2)), title: chats[1].title, account: 'work', kind: 'weekly', resetAt: now + 2 * HOUR + 24 * MIN, to: 'personal', state: 'waiting', at: now - 30 * MIN },
  s3: { id: 's3', chat: ID(3), file: stopFile(ID(3)), title: 'Refactor billing module', account: 'work', kind: 'session', resetAt: accountsList[0][4][1], pinned: true, state: 'waiting', at: now - 45 * MIN },
} })

const at = (days, h, m) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d.getTime() }
const sched = (n, id, title, when, text, status, why, extra) => Object.assign({ id: 'sched-' + n, sessionId: id, title, source: 'VS Code', at: when, text, files: [], kind: 'time', status, why: why || null, createdAt: now - HOUR, doneAt: null }, extra || {})
write(path.join(HOME, '.claude-hub', 'schedules.json'), { v: 1, items: [
  sched(1, ID(1), 'Fix login page', accountsList[0][4][1] + 30 * 1000, 'Run the whole test suite and tell me what is still failing.', 'waiting', null, { kind: 'reset', folder: 'C:/work/site' }),
  sched(2, ID(5), 'Tidy the settings screen', at(1, 9, 0), 'Good morning. Please pick up where you stopped yesterday and finish the settings page.', 'waiting'),
  sched(3, ID(4), 'Write the launch email', now - 20 * MIN, 'Add a line about the early-bird price.', 'sent', null, { doneAt: now - 20 * MIN }),
  sched(4, ID(3), 'Refactor billing module', now - 5 * HOUR, 'Start on the invoice export next.', 'missed', 'It was due at ' + new Date(now - 5 * HOUR).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\s?([AP])M$/i, (m, x) => ' ' + x.toLowerCase() + 'm') + ', but the hub wasn’t running then, and it was more than 30 minutes late when the hub was back, so it wasn’t sent.', { doneAt: now - 4 * HOUR }),
  sched(5, ID(2), 'Weekly report for the board, with the numbers from every region and a summary of what changed since last quarter', now - 2 * HOUR, 'Send me the draft.', 'failed', 'It couldn’t be sent: The chat isn’t open any more, so nothing was sent. Resume it, then schedule the message again.', { doneAt: now - 2 * HOUR }),
  sched(6, 'other-login-chat', 'Fix login page', now - 3 * HOUR, 'Check the admin login too.', 'failed', 'The chat was handed the message, but no answer came back (it took too long). It may have arrived: look in the chat before sending it again.', { doneAt: now - 3 * HOUR, maybe: true, folder: 'C:/work/admin-site' }),
] })

const push = new Push(path.join(HOME, 'push.json'), { send: async () => {} })
setInterval(() => {
  let list = []
  try { list = JSON.parse(fs.readFileSync(path.join(HOME, 'devices.json'), 'utf8')).devices || [] } catch { return }
  for (const d of list) if (!push.read().devices[d.id]) push.subscribe(d.id, { endpoint: 'https://push.example/' + d.id, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } })
}, 200).unref()

const app = createServer({ push, token: TOKEN, hookSecret: 'e'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no chats in the demo') } }),
  accounts: new Accounts({ home: HOME, switcherRoot: sw }), chats: { list: () => chats, recent: () => [] },
  playground: HOME, statePath: path.join(HOME, 'state.json'), devicesPath: path.join(HOME, 'devices.json'), pushPath: path.join(HOME, 'push.json'),
  sendMessage: async () => ({ ok: true }), limitsPath: path.join(HOME, 'limit-notices.json'), remindersPath: path.join(HOME, 'login-reminders.json'), log: (m) => console.log('  ' + m) })
app.listen(['127.0.0.1'], PORT).then(() => {
  console.log('Demo hub (made-up data, home ' + HOME + '): http://127.0.0.1:' + PORT + '/?t=' + TOKEN)
})
process.on('SIGINT', () => app.close().then(() => process.exit(0)))
