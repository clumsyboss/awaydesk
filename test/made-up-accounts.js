const fs = require('fs')
const path = require('path')
const { Accounts } = require('../src/accounts')
const { installFakeSwitcher } = require('./fake-switcher')

const HOUR = 3600 * 1000
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)) }

function seed(home, now) {
  const t = now || Date.now()
  installFakeSwitcher(home)
  const sw = path.join(home, '.claude-switcher')
  const list = [['work', 'Work', 'blue', 'uuid-work', [64, t + 2 * HOUR], [41, t + 72 * HOUR]], ['personal', 'Personal', 'green', 'uuid-personal', [8, t + 4 * HOUR], [22, t + 120 * HOUR]]]
  for (const [name, , , id, session, weekly] of list) {
    write(path.join(sw, 'profiles', name + '.enc'), 'not read')
    write(path.join(sw, 'profiles', name + '.meta.json'), { email: name + '@example.com', accountUuid: id, plan: 'Max 5x', loginExpiresAt: t + 480 * HOUR })
    write(path.join(sw, 'usage', id + '.json'), { fetchedAtMs: t, utilization: { limits: [
      { kind: 'session', percent: session[0], resets_at: new Date(session[1]).toISOString() },
      { kind: 'weekly_all', percent: weekly[0], resets_at: new Date(weekly[1]).toISOString() }] } })
  }
  write(path.join(sw, 'registry.json'), { accounts: list.map(([name, label]) => ({ name, label })), display: Object.fromEntries(list.map(([name, , color]) => [name, { color }])), liveLog: [{ name: 'work', at: t - 5 * HOUR }] })
  write(path.join(home, '.claude.json'), { oauthAccount: { emailAddress: 'work@example.com', accountUuid: 'uuid-work' } })
  return sw
}

const state = { tmp: null, labels: [], accounts: null, pictures: 0, bad: [] }

function start(o) {
  state.tmp = path.resolve(o.tmp)
  state.labels = o.labels || ['Work', 'Personal']
  state.accounts = o.accounts || null
  state.pictures = 0
  state.bad = []
}

const PAGE = `(() => {
  const live = [...document.querySelectorAll('[aria-label^="Accounts. Live:"]')].map((e) => e.getAttribute('aria-label').slice('Accounts. Live:'.length).trim())
  const text = (document.body ? document.body.innerText : '') + ' ' + [...document.querySelectorAll('[aria-label],[title]')].map((e) => (e.getAttribute('aria-label') || '') + ' ' + (e.getAttribute('title') || '')).join(' ')
  return { live, emails: text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g) || [] }
})()`

async function look(send, name) {
  let v = null
  try { v = (await send('Runtime.evaluate', { expression: PAGE, returnByValue: true })).result.value } catch {  }
  state.pictures++
  if (!v) return
  const other = v.live.filter((l) => !state.labels.includes(l)).concat(v.emails.filter((e) => !/@example\.(com|test)$/i.test(e)))
  if (other.length) state.bad.push((name || '(unnamed)') + ': ' + other.length + ' name(s) that are not made up')
}

function finish(check) {
  const a = state.accounts || new Accounts()
  const inside = (p) => path.resolve(p).toLowerCase().startsWith(state.tmp.toLowerCase() + path.sep)
  check('made-up accounts only: the Hub reads its Switcher folder and home folder from inside the test\'s temp folder', inside(a.switcherRoot) && inside(a.home), 'it reads a folder outside it')
  let shown = []
  let live = null
  let email = null
  try { const o = a.overview(); shown = o.accounts.map((x) => x.label); live = (o.accounts.find((x) => x.live) || {}).label || null; email = o.liveEmail } catch {  }
  check('made-up accounts only: the Accounts screen\'s accounts and the live one are the made-up labels (' + state.labels.join(', ') + ')', shown.length > 0 && shown.every((l) => state.labels.includes(l)) && (live === null || state.labels.includes(live)) && (email === null || /@example\.(com|test)$/i.test(email)), JSON.stringify(shown))
  check('made-up accounts only: the status line and the text of every picture show only made-up names, no outside e-mail address (' + state.pictures + ' pictures looked at)', state.pictures > 0 && state.bad.length === 0, state.bad.slice(0, 3).join('; '))
}

module.exports = { seed, start, look, finish }
