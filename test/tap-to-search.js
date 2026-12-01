const fs = require('fs')
const path = require('path')
const { check, finish } = require('./pipe-helpers')

const web = path.join(__dirname, '..', 'web')
const read = (...p) => fs.readFileSync(path.join(web, ...p), 'utf8')
const css = read('src', 'index.css').replace(/\/\*[\s\S]*?\*\//g, '')

function block(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i)
  }
  return ''
}
const media = css.match(/@media\s*\(\s*pointer\s*:\s*coarse\s*\)\s*\{/)
const inside = media ? block(css, media.index + media[0].length - 1) : ''
const outside = media ? css.slice(0, media.index) + css.slice(media.index + media[0].length + inside.length + 1) : css
const rules = [...inside.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].replace(/\s+/g, ' ').trim(), body: m[2] }))
const none = rules.find((r) => /user-select\s*:\s*none/.test(r.body))
const text = rules.find((r) => /(?<!-webkit-)user-select\s*:\s*text/.test(r.body))

console.log('tap to search: a touch screen')
check('the stylesheet has a rule for a touch screen (pointer: coarse)', !!media && rules.length >= 2)
check('in it, the whole app (html, body and everything in it) is not selectable, with and without the -webkit- name', !!none && /\bhtml\b/.test(none.sel) && /\bbody \*/.test(none.sel) && /-webkit-user-select\s*:\s*none/.test(none.body))
check('and input, textarea and contenteditable stay selectable, so typing, pasting and editing work', !!text && /input/.test(text.sel) && /textarea/.test(text.sel) && /\[contenteditable\]/.test(text.sel) && /-webkit-user-select\s*:\s*text/.test(text.body))
check('the exception is at least as specific as the rule, so it wins', !!none && !!text && text.sel.split(',').every((s) => s.trim().startsWith('body ')))
const important = (body, value) => ['-webkit-user-select', 'user-select'].every((n) => new RegExp('(?<![-\\w])' + n + '\\s*:\\s*' + value + '\\s*!important').test(body))
check('both declarations of the rule are important, so no class can make text selectable on a touch screen', !!none && important(none.body, 'none'))
check('both declarations of the exception are important too, so the fields still win over the rule', !!text && important(text.body, 'text'))
check('no rule outside that media query makes anything unselectable (a mouse or trackpad selects as before)', !/user-select\s*:\s*none/.test(outside))
check('both pages of the web app (the app and the pairing page) load that stylesheet', /index\.css/.test(read('src', 'main.tsx')) && /index\.css/.test(read('src', 'pair.tsx')))
check('nothing else was changed against a tap: the conversation\'s scrolling part has no tabindex of its own', !/<MessageScrollerViewport\b[^>]*tabIndex/.test(read('src', 'components', 'chat', 'conversation.tsx')))
console.log('tap to search: copying stays possible through the buttons that exist')
const card = read('src', 'components', 'pair-link-card.tsx')
check('the pairing link box still selects whole for a mouse (select-all) and the card still has its Copy button', /select-all/.test(card) && /onClick=\{copy\}/.test(card) && /copyText\(/.test(card) && /CopyIcon/.test(card))
check('a reply has its Copy', /copyText\(/.test(read('src', 'components', 'chat', 'reply-actions.tsx')) && /CopyIcon/.test(read('src', 'components', 'chat', 'reply-actions.tsx')))
check('code and differences have their Copy', /copyText\(/.test(read('src', 'components', 'code', 'code-block.tsx')) && /CopyIcon/.test(read('src', 'components', 'code', 'code-block.tsx')))

finish()
