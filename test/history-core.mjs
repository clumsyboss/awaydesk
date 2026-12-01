import { pathToFileURL } from 'node:url'
import path from 'node:path'

const core = (f) => import(pathToFileURL(path.join(import.meta.dirname, '..', 'web', 'src', 'core', f + '.ts')).href)
const { pagingOf, earlierRequest, withEarlier, rowKey } = await core('paging')
const { searchEvents } = await core('search')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const said = (t) => ({ kind: 'user', text: t })
const answer = (t) => ({ kind: 'assistant', text: t })

console.log('core: earlier messages, page by page')
{
  const p = pagingOf({ before: 5000, more: true })
  check('a chat that has more says where they end', p.more && p.before === 5000 && !p.loading && p.earlier === 0)
  check('none when the PC says none, or the place is not one', !pagingOf({ before: 5000 }).more && !pagingOf({ before: 0, more: true }).more && !pagingOf({ before: -3, more: true }).more && !pagingOf({ before: 'x', more: true }).more && !pagingOf({}).more)
  check('a hub chat has more by the step its oldest events start at', pagingOf({ more: true, anchor: 'toolu_1' }).more && pagingOf({ more: true, anchor: 'toolu_1' }).anchor === 'toolu_1')
  check('the request asks for the page before that place', JSON.stringify(earlierRequest('c:1', p)) === JSON.stringify({ type: 'historyBefore', chatId: 'c:1', before: 5000 }))
  check('or before that step', JSON.stringify(earlierRequest('h', pagingOf({ more: true, anchor: 'toolu_1' }))) === JSON.stringify({ type: 'historyBefore', chatId: 'h', anchor: 'toolu_1' }))
  check('nothing is asked for twice while a page is on its way, nor when there is no more', noRequest(p))
  function noRequest(x) { return earlierRequest('c:1', { ...x, loading: true }) === null && earlierRequest('c:1', { ...x, more: false }) === null && earlierRequest('c:1', undefined) === null }

  const events = [said('cherry'), answer('d')]
  const r = withEarlier(events, p, { events: [said('a'), answer('b')], before: 1200, more: true })
  check('a page goes in front of what the chat has', r.events.map((e) => e.text).join('') === 'abcherryd' && r.paging.before === 1200 && r.paging.more && !r.paging.loading && r.paging.earlier === 2)
  check('rows keep their keys as pages come: what came first starts at 0, earlier ones are below it', rowKey(2, r.paging) === '0' && rowKey(0, r.paging) === '-2' && rowKey(0, p) === '0')
  const r2 = withEarlier(r.events, r.paging, { events: [said('start')], before: 0, more: true })
  check('the start of the chat: no more, whatever else is said', !r2.paging.more && r2.paging.earlier === 3 && r2.events[0].text === 'start')
  const r3 = withEarlier(events, p, { events: 'nonsense', before: 'x' })
  check('a page that makes no sense changes nothing and asks no more', r3.events === events && !r3.paging.more && r3.paging.earlier === 0)

  const hubEvents = [answer('k29'), { kind: 'tool', id: 'toolu_h', name: 'Bash', text: 'ls' }, answer('keep 2')]
  const hp = pagingOf({ more: true, anchor: 'toolu_h' })
  const h = withEarlier(hubEvents, hp, { events: [said('h0'), answer('k29'), said('keep 1')], before: 0, more: false, anchor: 'toolu_h' })
  check('a hub chat\'s page replaces what it had before its oldest step (the page has that), with nothing twice', h.events.map((e) => e.text).join(',') === 'h0,k29,keep 1,ls,keep 2' && h.paging.earlier === 2)
  check('and the rows from that step on keep their keys', rowKey(3, h.paging) === '1' && rowKey(1, hp) === '1')

  const hits = searchEvents(r.events, 'cherry')
  check('search still finds the row a match is in, by its key', hits.length >= 1 && rowKey(hits.find((x) => r.events[x.index].text === 'cherry').index, r.paging) === '0')
}

console.log('\n' + passed + ' passed, ' + failed + ' failed')
console.log('TEST-FILE-COMPLETE ' + (passed + failed))
process.exit(failed ? 1 : 0)
