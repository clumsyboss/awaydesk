const Module = require('module')
const path = require('path')

const messages = []
const answers = []
const opened = []
const commands = {}
const stacks = {}
const bars = []
const outputs = []
const shared = new Map()
const panels = []
const clipboard = { text: '' }
let focused = true
const focusFns = []

function answer(re, button) { answers.push({ re, button }) }
async function say(kind, m, ...rest) {
  const opts = rest[0] && typeof rest[0] === 'object' ? rest.shift() : {}
  messages.push({ kind, text: m, buttons: rest, modal: !!opts.modal, detail: opts.detail || '' })
  const i = answers.findIndex((a) => a.re.test(m))
  if (i < 0) return undefined
  const b = answers.splice(i, 1)[0].button
  return b
}

const vscode = {
  StatusBarAlignment: { Left: 1, Right: 2 },
  ProgressLocation: { Notification: 15 },
  ViewColumn: { Active: -1, One: 1 },
  ThemeColor: class { constructor(id) { this.id = id } },
  MarkdownString: class { constructor(v) { this.value = v } },
  Uri: { file: (f) => ({ fsPath: f, toString() { return 'file:///' + f } }) },
  window: {
    state: { get focused() { return focused } },
    onDidChangeWindowState: (fn) => { focusFns.push(fn); return { dispose() {} } },
    createOutputChannel: (name) => {
      const o = { name, lines: [], shown: 0, appendLine(l) { o.lines.push(l) }, append(t) { o.lines.push(t) }, clear() { o.lines.length = 0 }, show() { o.shown++ }, dispose() {} }
      outputs.push(o)
      return o
    },
    createStatusBarItem: () => {
      const s = { text: '', tooltip: '', command: null, shown: false, show() { s.shown = true }, hide() { s.shown = false }, dispose() { s.disposed = true } }
      bars.push(s)
      return s
    },
    showInformationMessage: (m, ...r) => say('info', m, ...r),
    showWarningMessage: (m, ...r) => say('warn', m, ...r),
    showErrorMessage: (m, ...r) => say('error', m, ...r),
    withProgress: async (o, fn) => { messages.push({ kind: 'progress', text: o.title }); return fn({ report() {} }, { isCancellationRequested: false }) },
    createWebviewPanel: (type, title, column, opts) => {
      const handlers = []
      const disposeFns = []
      const p = { type, title, column, opts, visible: true, revealed: 0, disposed: false,
        webview: { html: '', options: null, cspSource: 'vscode-resource://fake', posted: [], asWebviewUri: (u) => 'vscode-resource://fake/' + require('path').basename(u.fsPath),
          postMessage: (m) => { p.webview.posted.push(m); return Promise.resolve(true) }, onDidReceiveMessage: (fn) => { handlers.push(fn); return { dispose() {} } } },
        reveal() { p.revealed++ }, onDidDispose: (fn) => { disposeFns.push(fn); return { dispose() {} } },
        dispose() { if (p.disposed) return; p.disposed = true; for (const f of disposeFns) f() },
        async send(m) { await Promise.all(handlers.map((fn) => fn(m))) },
        states() { return p.webview.posted.filter((m) => m.type === 'state').map((m) => m.state) },
        last() { const x = p.states(); return x[x.length - 1] } }
      panels.push(p)
      return p
    },
    showTextDocument: async (doc) => { opened.push(doc.uri.fsPath); return {} },
  },
  env: { clipboard: { writeText: async (t) => { clipboard.text = t } } },
  workspace: {
    openTextDocument: async (uri) => {
      require('fs').statSync(uri.fsPath)
      return { uri }
    },
  },
  commands: {
    registerCommand: (id, fn) => {
      (stacks[id] = stacks[id] || []).push(fn)
      commands[id] = fn
      return { dispose() { stacks[id] = stacks[id].filter((f) => f !== fn); if (stacks[id].length) commands[id] = stacks[id][stacks[id].length - 1]; else delete commands[id] } }
    },
    executeCommand: async (id, ...a) => {
      if (!commands[id]) {
        const e = installed.find((x) => !x.isActive && x.contributes.includes(id))
        if (e) await e.activate()
      }
      if (!commands[id]) throw new Error('command \'' + id + '\' not found')
      return commands[id](...a)
    },
  },
  extensions: {
    getExtension: (id) => installed.find((x) => x.id === id && !x.removed),
    onDidChange: (fn) => { changeFns.push(fn); return { dispose() { const i = changeFns.indexOf(fn); if (i >= 0) changeFns.splice(i, 1) } } },
  },
}

const installed = []
const changeFns = []
function install(x) {
  const e = { isActive: false, extensionKind: 1, contributes: [], ...x }
  e.contributes = ((e.packageJSON && e.packageJSON.contributes && e.packageJSON.contributes.commands) || []).map((c) => c.command)
  const run = x.activate
  let once = null
  e.activate = () => (once = once || Promise.resolve().then(() => run && run()).then((r) => { e.isActive = true; return r }))
  installed.push(e)
  for (const f of [...changeFns]) f()
  return e
}
function uninstall(id) {
  const i = installed.findIndex((x) => x.id === id)
  if (i >= 0) installed.splice(i, 1)
  for (const f of [...changeFns]) f()
}

const origLoad = Module._load
Module._load = function (req, parent, isMain) {
  if (req === 'vscode') return vscode
  return origLoad.call(this, req, parent, isMain)
}

const EXT = path.join(__dirname, '..')

function load() {
  for (const k of Object.keys(require.cache)) {
    if (k.startsWith(EXT + path.sep) && !k.startsWith(path.join(EXT, 'test') + path.sep)) delete require.cache[k]
  }
  return require(path.join(EXT, 'extension.js'))
}

let lastExt = null

function window(o) {
  o = o || {}
  const ext = load()
  if (o.platform) ext._test.setPlatform(o.platform)
  if (o.before) o.before(ext)
  const context = {
    extensionPath: o.bundle || process.env.AWAYDESK_TEST_BUNDLE,
    extension: { packageJSON: { version: o.version || '0.1.0' } },
    subscriptions: [],
    globalState: { get: (k) => shared.get(k), update: async (k, v) => { shared.set(k, v) }, keys: () => [...shared.keys()] },
  }
  ext.activate(context)
  lastExt = ext
  return { ext, context, ready: ext._test.ready(), close() { ext.deactivate(); for (const d of context.subscriptions) { try { d.dispose() } catch {  } } } }
}

const setUpPc = () => lastExt._test.life().setup()

function setFocus(v) { focused = v; for (const f of focusFns) f({ focused: v }) }

module.exports = { setUpPc, vscode, panels, clipboard, messages, answers, answer, commands, bars, outputs, opened, shared, window, load, setFocus, install, uninstall, installed,
  said: (re) => messages.filter((m) => re.test(m.text)),
  clear: () => { messages.length = 0; answers.length = 0 } }
