const path = require('path')
const url = require('url')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const load = (f) => import(url.pathToFileURL(path.join(__dirname, '..', 'web', 'src', 'core', f)).href)

async function main() {
  const edits = await load('edits.js')
  const todos = await load('todos.js')
  const text = await load('text.js')
  const tree = await load('dom-tree.js')

  console.log('edits as before and after')
  {
    const rows = edits.lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n')
    check('a change shows the old line removed and the new one added, numbered on both sides', JSON.stringify(rows) ===
      JSON.stringify([{ t: 'same', text: 'a', a: 1, b: 1 }, { t: 'del', text: 'b', a: 2 }, { t: 'add', text: 'B', b: 2 }, { t: 'same', text: 'c', a: 3, b: 3 }, { t: 'add', text: 'd', b: 4 }]))
    check('lines added and removed are counted', JSON.stringify(edits.diffStats(rows)) === '{"add":2,"del":1}')
    check('a part with no newline at its end still compares by lines', edits.diffStats(edits.lineDiff('x', 'y')).add === 1 && edits.diffStats(edits.lineDiff('x', 'y')).del === 1)
    check('nothing before: every line is added', edits.diffStats(edits.lineDiff('', 'one\ntwo\n')).add === 2 && edits.diffStats(edits.lineDiff('', '')).add === 0)
    const huge = Array.from({ length: 3000 }, (_, i) => 'l' + i).join('\n')
    const hr = edits.lineDiff(huge, huge + '\nmore')
    check('a very big diff doesn\'t stall: it shows all removed, then all added', hr.length === 6001 && hr[0].t === 'del' && hr.at(-1).t === 'add')
    const long = Array.from({ length: 30 }, (_, i) => 'k' + i)
    const gapped = edits.withGaps(edits.lineDiff(long.join('\n'), long.map((l, i) => (i === 15 ? 'changed' : l)).join('\n')), 3)
    check('long runs of unchanged lines fold into a gap', gapped.filter((r) => r.t === 'gap').map((r) => r.n).join() === '12,11' && gapped.length === 10)
    check('a diff with nothing changed is shown whole', edits.withGaps(edits.lineDiff('a\nb', 'a\nb')).length === 2)

    const tool = (id, name, input, extra) => Object.assign({ kind: 'tool', id, name, input }, extra || {})
    const evs = [
      { kind: 'user', text: 'go' },
      tool('e1', 'Edit', { file_path: 'C:\\app\\src\\a.js', old_string: 'one\ntwo', new_string: 'one\n2\nthree' }),
      tool('e2', 'Edit', { file_path: 'C:/app/src/A.js', old_string: 'x', new_string: 'y', replace_all: true }),
      tool('w1', 'Write', { file_path: '/home/me/new.txt', content: 'a\nb\nc\n' }),
      tool('m1', 'MultiEdit', { file_path: '/home/me/b.ts', edits: [{ old_string: 'p', new_string: 'q' }, { old_string: 'r\ns', new_string: 't' }] }),
      tool('bad', 'Edit', { file_path: '/home/me/b.ts', old_string: 'zz', new_string: 'yy' }),
      tool('b1', 'Bash', { command: 'ls' }),
      tool('nope', 'Edit', undefined),
      tool('w2', 'Write', { file_path: '/home/me/old.txt', content: 'x' }),
    ]
    const results = new Map([['bad', { ok: false, text: 'String not found' }], ['w1', { ok: true, text: 'File created successfully at: /home/me/new.txt' }], ['w2', { ok: true, text: 'The file /home/me/old.txt has been updated successfully.' }]])
    const files = edits.filesChanged(evs, results)
    check('files changed: each file once, in the order first touched, whatever the slashes or capitals', files.map((f) => f.name).join() === 'a.js,new.txt,b.ts,old.txt' && files[0].edits.length === 2)
    check('with how many lines were added and removed in all (a failed change is not counted, but listed; a replace-all of unknown size is listed, not counted)', files[0].add === 2 && files[0].del === 1 && files[0].inexact === true &&
      files[2].edits.length === 3 && files[2].edits[2].failed === true && files[2].add === 2 && files[2].del === 3 && files[2].inexact === false)
    check('a call with no input, and tools that change no file, are left out', files.length === 4)
    check('a new file counts every line; a Write over an existing file is a rewrite of unknown size, left out of the totals (not +all lines)', files[1].add === 3 && files[1].del === 0 && files[1].edits[0].how === 'new' && files[3].edits[0].how === 'replaced' &&
      files[3].edits[0].exact === false && files[3].add === 0 && files[3].inexact === true && edits.writeKind('') === 'unknown')
    check('replace all is carried', files[0].edits[1].all === true && files[0].edits[0].all === false)
    check('a diff is worked out once per call', edits.editsOf(evs[1])[0].rows === edits.editsOf(evs[1])[0].rows && edits.editsOf(evs[6]) === null)
  }

  console.log('the to-do list')
  {
    const tool = (id, name, input) => ({ kind: 'tool', id, name, input })
    const res = (list) => new Map(list.map(([id, ok, t]) => [id, { ok, text: t }]))
    check('no list in a chat that doesn\'t use these tools', todos.todosOf([{ kind: 'user', text: 'hi' }, tool('x', 'Bash', { command: 'ls' })], new Map()) === null)
    const evs = [
      tool('c1', 'TaskCreate', { subject: 'Read the code', activeForm: 'Reading the code' }),
      tool('c2', 'TaskCreate', { subject: 'Fix the bug' }),
      tool('c3', 'TaskCreate', { subject: 'Add a test', description: 'd' }),
      tool('u1', 'TaskUpdate', { taskId: '1', status: 'completed' }),
      tool('u2', 'TaskUpdate', { taskId: '2', status: 'in_progress', activeForm: 'Fixing the bug' }),
      tool('l', 'TaskList', {}),
      tool('u3', 'TaskUpdate', { taskId: '3', subject: 'Add two tests' }),
    ]
    const r = res([['c1', true, 'Task #1 created successfully: Read the code'], ['c2', true, 'Task #2 created successfully: Fix the bug'], ['c3', true, 'Task #3 created successfully: Add a test']])
    let l = todos.todosOf(evs, r)
    check('tasks are replayed: created pending, then updated', l.total === 3 && l.done === 1 && l.items[0].status === 'completed' && l.items[2].text === 'Add two tests' && l.items[2].status === 'pending')
    check('the one in progress is the current, with what it is doing', l.current.text === 'Fix the bug' && l.current.activeForm === 'Fixing the bug')
    l = todos.todosOf(evs.concat(tool('u4', 'TaskUpdate', { taskId: '2', status: 'deleted' })), r)
    check('a deleted task is gone', l.total === 2 && l.current === null && !l.items.some((t) => t.text === 'Fix the bug'))
    l = todos.todosOf(evs.concat(tool('u5', 'TaskUpdate', { taskId: '3', status: 'completed' })), new Map([...r, ['u5', { ok: false, text: 'No such task' }]]))
    check('a call that failed changes nothing', l.items[2].status === 'pending')
    l = todos.todosOf(evs.slice(0, 3).concat(evs.slice(3, 5)), new Map())
    check('without the replies (out of view), tasks take the numbers in order', l.total === 3 && l.items[0].status === 'completed' && l.items[1].status === 'in_progress')
    l = todos.todosOf([tool('a', 'TaskCreate', { subject: 'Later one' }), tool('b', 'TaskUpdate', { taskId: '8', status: 'completed' })], res([['a', true, 'Task #7 created successfully: Later one']]))
    check('a task known by its reply keeps that number; updates to tasks not seen are ignored', l.total === 1 && l.items[0].id === '7' && l.done === 0)
    l = todos.todosOf([tool('a', 'TaskCreate', { subject: 'First seen' }), tool('b', 'TaskCreate', { subject: 'Second' }), tool('c', 'TaskUpdate', { taskId: '8', status: 'completed' })], res([['a', true, 'Task #7 created successfully: x']]))
    check('a task whose reply is missing is numbered after the one before it', l.items[1].id === '8' && l.items[1].status === 'completed')
    check('a failed create adds nothing', todos.todosOf([tool('a', 'TaskCreate', { subject: 'x' })], res([['a', false, 'bad']])) === null)
    check('the reply\'s number is read from its start only', todos.createdId('Task #12 created successfully: x') === '12' && todos.createdId('Failed. Task #1 created successfully') === null && todos.createdId(undefined) === null)
    const tw = todos.todosOf([tool('t1', 'TodoWrite', { todos: [{ content: 'A', status: 'completed', activeForm: 'Doing A' }, { content: 'B', status: 'in_progress', activeForm: 'Doing B' }, { content: 'C', status: 'weird' }, { nope: 1 }] }),
      tool('t2', 'TodoWrite', { todos: [{ content: 'A', status: 'completed' }, { content: 'B', status: 'completed' }, { content: 'C', status: 'in_progress', activeForm: 'Doing C' }] })], new Map())
    check('TodoWrite writes the whole list each time: the latest counts', tw.total === 3 && tw.done === 2 && tw.current.text === 'C' && tw.current.activeForm === 'Doing C')
    check('and one with an odd status counts as waiting', todos.todosOf([tool('t1', 'TodoWrite', { todos: [{ content: 'C', status: 'weird' }] })], new Map()).items[0].status === 'pending')
    check('an empty TodoWrite shows nothing', todos.todosOf([tool('t1', 'TodoWrite', { todos: [] })], new Map()) === null)
  }

  console.log('text and code')
  {
    check('terminal colours and cursor codes are taken out', text.stripAnsi('\u001b[31mred\u001b[0m \u001b[1;32mgreen\u001b[0m\r\nline\u001b]0;title\u0007ok\rprogress') === 'red green\r\nlineokprogress')
    const read = text.readLines('     1→const a = 1\n     2→\n   103→  return a\n\n<system-reminder>Whenever you read a file…</system-reminder>\n')
    check('a Read\'s numbered lines come back as code and numbers, the reminder dropped', read && read.numbers.join() === '1,2,103' && read.code === 'const a = 1\n\n  return a')
    check('text not in that shape is left alone', text.readLines('just some text\nmore') === null && text.readLines('') === null && text.readLines('   1→ok\nbut this isn\'t') === null)
    check('which language a file is in, by its name', text.langOf('C:\\x\\App.TSX') === 'typescript' && text.langOf('a.ps1') === 'powershell' && text.langOf('Makefile') === null && text.langOf('x.yml') === 'yaml' && text.langOf('a.html') === 'xml')
    check('and which a code block names', text.langName('ts') === 'typescript' && text.langName('PowerShell') === 'powershell' && text.langName('shell') === 'bash' && text.langName('c#') === 'csharp' && text.langName('klingon') === null && text.langName('') === null)
    check('lines are counted, and the first few cut', text.countLines('a\nb\n') === 2 && text.countLines('') === 0 && text.firstLines('a\nb\nc\nd', 2).hidden === 2 && text.firstLines('a\nb', 5).hidden === 0 && text.baseName('C:\\a\\b.txt') === 'b.txt')

    const hast = [{ type: 'element', tagName: 'span', properties: { className: ['hljs-comment'] }, children: [{ type: 'text', value: '/* a\n b */' }] },
      { type: 'text', value: '\nlet ' }, { type: 'element', tagName: 'span', properties: { className: ['hljs-string', 'evil" onclick="x'] }, children: [{ type: 'text', value: '"s"' }, { type: 'element', tagName: 'span', properties: { className: ['hljs-subst'] }, children: [{ type: 'text', value: '${x}' }] }] }]
    const lines = tree.splitLines(hast)
    check('highlighted code is split into lines, a comment across lines kept coloured on each', lines.length === 3 && lines[0][0].cls === 'hljs-comment' && lines[0][0].text === '/* a' && lines[1][0].text === ' b */' && lines[1][0].cls === 'hljs-comment')
    check('each piece carries the innermost colour class', lines[2][0].text === 'let ' && !lines[2][0].cls && lines[2][1].cls === 'hljs-string' && lines[2][2].cls === 'hljs-subst')
    check('a line with nothing on it is empty', tree.plainLines('a\n\nb').map((l) => l.length).join() === '1,0,1')
    const doc = { createElement: (t) => ({ t, className: '', textContent: '', kids: [], append(...k) { this.kids.push(...k) } }), createTextNode: (s) => ({ text: s }) }
    const into = doc.createElement('div')
    tree.appendPieces(into, [{ text: 'a', cls: 'hljs-keyword' }, { text: 'b' }, { text: 'c', cls: 'bad class" onclick' }], doc)
    check('pieces become elements and text nodes, and only the highlighter\'s own class names are used', into.kids.length === 3 && into.kids[0].className === 'hljs-keyword' && into.kids[1].text === 'b' && into.kids[2].text === 'c')
  }

  console.log('phase 1 fixes: a Read as Claude Code writes it today')
  {
    const sample = '228\t/**\n229\t * The thing.\n230\t */\n231\t\n232\texport function a() {\n233\t\treturn 1\n234\t}\n\n<system-reminder>\nWhenever you read a file, consider whether it would be considered malware.\n</system-reminder>\n'
    const r = text.readLines(sample)
    check('a number, a tab and the line (no padding, no arrow) reads as code with real numbers', r && r.numbers.join() === '228,229,230,231,232,233,234' && r.code.split('\n')[5] === '\treturn 1' && r.code.split('\n')[3] === '')
    check('the old arrow shape still reads, and a mix of other text does not', text.readLines('  7→x\n  8→y').numbers.join() === '7,8' && text.readLines('228\tok\nno number here') === null)
    const slices = text.sliceLines(Array.from({ length: 100 }, (_, i) => 'line ' + i).join('\n'), 120)
    check('big code is cut into slices of whole lines, none lost', slices.length > 5 && slices.join('\n').split('\n').length === 100 && slices.every((s) => s.length <= 120) && text.sliceLines('a'.repeat(500), 100).length === 1 && text.sliceLines('', 10).length === 1)
  }

  console.log('phase 1 fixes: exact edits')
  {
    const tool = (id, name, input) => ({ kind: 'tool', id, name, input })
    const patch = [{ oldStart: 812, oldLines: 4, newStart: 812, newLines: 5, lines: [' keep a', '-old b', '+new b', '+new c', ' keep d', ' keep e'] },
      { oldStart: 900, oldLines: 2, newStart: 901, newLines: 2, lines: [' tail', '-gone', '+here'] }]
    const rows = edits.patchRows(patch)
    check('a structuredPatch is drawn with the file\'s own line numbers, hunk by hunk, with a gap between hunks', rows[0].a === 812 && rows[0].b === 812 && rows[1].t === 'del' && rows[1].a === 813 && rows[2].b === 813 && rows[3].b === 814 &&
      rows[4].a === 814 && rows[4].b === 815 && rows.find((r) => r.t === 'gap').n === 900 - 816 && rows.at(-1).t === 'add' && rows.at(-1).b === 902 && edits.patchRows([]) === null && edits.patchRows('x') === null)
    const edit = tool('e', 'Edit', { file_path: '/a/b.js', old_string: 'x\ny', new_string: 'x\nz' })
    const plain = edits.editsOf(edit)[0]
    check('without a patch an Edit shows the old and new text with NO line numbers (not 1, 2, 3)', plain.rows.every((r) => r.a === undefined && r.b === undefined) && plain.add === 1 && plain.del === 1 && plain.exact === true)
    const exact = edits.editsOf(edit, { ok: true, added: 4, removed: 3 }, { structuredPatch: patch, replaceAll: false })[0]
    check('with the whole result, the patch\'s rows and counts are used', exact.rows === undefined || exact.rows[0].a === 812, JSON.stringify(exact.rows[0]))
    check('counts come from the patch rows', exact.add === 3 && exact.del === 2 && exact.exact === true)
    const counted = edits.editsOf(edit, { ok: true, added: 7, removed: 5 })[0]
    check('with only the short look\'s added and removed, those are the counts', counted.add === 7 && counted.del === 5 && counted.exact === true)
    const all = tool('r', 'Edit', { file_path: '/a/b.js', old_string: 'x', new_string: 'y', replace_all: true })
    const allNo = edits.editsOf(all, { ok: true })[0]
    check('replace-all without counts reads "every match" and is not counted as one change', allNo.all === true && allNo.exact === false)
    check('replace-all with counts from the PC is counted', edits.editsOf(all, { ok: true, added: 40, removed: 40 })[0].exact === true && edits.editsOf(all, { ok: true, added: 40, removed: 40 })[0].add === 40)
    check('the full result can say replace-all when the input did not', edits.editsOf(edit, { ok: true }, { replaceAll: true })[0].all === true)
    const write = tool('w', 'Write', { file_path: '/a/c.txt', content: 'one\ntwo\nthree\n' })
    check('a Write the PC says created is new, every line counted', (() => { const d = edits.editsOf(write, { ok: true }, { kind: 'create' })[0]; return d.how === 'new' && d.add === 3 && d.exact })())
    const over = edits.editsOf(write, { ok: true }, { kind: 'update' })[0]
    check('a Write over a file, no counts: rewrote the file, size unknown, not +all lines', over.how === 'replaced' && over.exact === false && over.add === 0)
    const overP = edits.editsOf(write, { ok: true, added: 1, removed: 1 }, { kind: 'update', structuredPatch: [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 1, lines: ['-2', '+two'] }] })[0]
    check('a Write over a file with a patch shows the real change, +1 -1', overP.exact === true && overP.add === 1 && overP.del === 1 && overP.rows[0].a === 2)
    const files = edits.filesChanged([edit, write, all], new Map([['e', { ok: true, added: 4, removed: 3 }], ['w', { ok: true, text: 'The file /a/c.txt has been updated successfully.' }], ['r', { ok: true }]]))
    check('files changed counts from the short look when it has counts, and leaves a rewrite and a replace-all out', files.find((f) => f.name === 'b.js').add === 4 && files.find((f) => f.name === 'b.js').inexact === true && files.find((f) => f.name === 'c.txt').add === 0 && files.find((f) => f.name === 'c.txt').inexact === true)
  }

  console.log('phase 1 fixes: results that are not found, folding, jump buttons, to-do list')
  {
    const missed = await load('missed.js')
    const reading = await load('reading.js')
    const m = missed.createMissed()
    check('a result the PC could not find is not asked for again while the chat is the same size', !m.has('c1', 't1', 10) && (m.remember('c1', 't1', 10), m.has('c1', 't1', 10)) && m.has('c1', 't1', 9) && !m.has('c1', 't2', 10) && !m.has('c2', 't1', 10))
    check('it is asked for again once the chat has grown', !m.has('c1', 't1', 11) && !m.has('c1', 't1', 10))
    for (let i = 0; i < 600; i++) m.remember('c', 'id' + i, 1)
    check('the memory is bounded', !m.has('c', 'id0', 1) && m.has('c', 'id599', 1))

    check('a long reply folds only if it was already finished when the chat opened', reading.foldsReply({ long: true, index: 3, loaded: 10 }) === true && reading.foldsReply({ long: true, index: 10, loaded: 10 }) === false && reading.foldsReply({ long: true, index: 25, loaded: 10 }) === false)
    check('a short reply never folds, and nothing folds before the chat has loaded', reading.foldsReply({ long: false, index: 3, loaded: 10 }) === false && reading.foldsReply({ long: true, index: 0, loaded: 0 }) === false)
    const sees = (canScrollEnd, visible) => reading.jumpsOf({ canScrollEnd, lastUser: 'u', visible })
    check('no jump button at the bottom, even while Claude is writing', JSON.stringify(sees(false, [])) === '{"down":false,"up":false}')
    check('scrolled away: down shows; up only when the last message sent is out of sight', JSON.stringify(sees(true, ['x'])) === '{"down":true,"up":true}' && JSON.stringify(sees(true, ['u'])) === '{"down":true,"up":false}' && reading.jumpsOf({ canScrollEnd: true, lastUser: null, visible: [] }).up === false)

    const tool = (id, name, input) => ({ kind: 'tool', id, name, input })
    const older = [tool('o1', 'TaskCreate', { subject: 'Old one' }), tool('o2', 'TaskCreate', { subject: 'Old two' }), { kind: 'tool-result', id: 'o1', ok: true, text: 'Task #1 created successfully: Old one' }, { kind: 'tool-result', id: 'o2', ok: true, text: 'Task #2 created successfully: Old two' }, tool('o3', 'TaskUpdate', { taskId: '1', status: 'completed' })]
    const now = [tool('n1', 'TaskUpdate', { taskId: '2', status: 'in_progress' }), tool('n2', 'TaskCreate', { subject: 'New three' })]
    const l = todos.todosOf(now, new Map([['n2', { ok: true, text: 'Task #3 created successfully: New three' }]]), older)
    check('older task steps from the server are replayed first, so the card is not partial', l.total === 3 && l.done === 1 && l.current.text === 'Old two' && l.items[2].id === '3')
    const partial = todos.todosOf(now, new Map())
    check('without them the update to a task not seen is ignored (the old behaviour)', partial.total === 1)
    const mix = todos.todosOf([tool('a', 'TodoWrite', { todos: [{ content: 'A', status: 'pending' }, { content: 'B', status: 'pending' }] }), tool('b', 'TaskCreate', { subject: 'C' })], new Map())
    check('after a TodoWrite, a new task takes the next number, not 1', mix.items.map((t) => t.id).join() === '1,2,3')
  }

  console.log('phase 1 fixes: the server field names')
  {
    const write = { kind: 'tool', id: 'w', name: 'Write', input: { file_path: '/a/c.txt', content: 'x' } }
    const d = edits.editsOf(write, { kind: 'tool-result', ok: true, change: 'update', added: 2, removed: 1 })[0]
    check('the short look says change (update), with added and removed', d.how === 'replaced' && d.add === 2 && d.del === 1 && d.exact === true)
    check('a new file by change create', edits.editsOf(write, { kind: 'tool-result', ok: true, change: 'create', added: 1, removed: 0 })[0].how === 'new')
    check('a cut patch is flagged', edits.resultInfo({}, { patchCut: true }).patchCut === true && edits.resultInfo({}, {}).patchCut === false)
    const l = todos.todosOf([{ kind: 'tool', id: 'a', name: 'TaskCreate', input: { subject: 'S' }, created: '9' }], new Map())
    check('a TaskCreate from the server carries its number as created', l.items[0].id === '9')
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
