const fs = require('fs')
const os = require('os')
const path = require('path')
const { promisify } = require('util')
const { StringDecoder } = require('string_decoder')

const fsp = fs.promises
const readAsync = promisify(fs.read)
const realAsync = promisify(fs.realpath.native)

const WIN = process.platform === 'win32'
const FOLD = WIN || process.platform === 'darwin'
const WHOLE_BYTES = 2 * 1024 * 1024
const DEFAULT_LINES = 2000
const MAX_RANGE_BYTES = 2 * 1024 * 1024
const COUNT_ALL_BYTES = 256 * 1024 * 1024
const MAX_ENTRIES = 2000
const MAX_SCANNED = 20000
const MAX_TOUCHED = 200
const MAX_TOUCHED_KEPT = 2000
const MAX_PENDING = 5000
const HTTP_MAX_BYTES = 100 * 1024 * 1024
const GIT_TIMEOUT_MS = 10000
const GIT_MAX_OUTPUT = 8 * 1024 * 1024
const MAX_DIFF_LINES = 5000
const MAX_UNTRACKED_BYTES = 2 * 1024 * 1024
const COUNT_BUDGET_BYTES = 32 * 1024 * 1024
const TRANSCRIPT_CHUNK = 1024 * 1024
const SECRET_DIR_TTL_MS = 60 * 1000
const SECRET_INODES_TTL_MS = 5 * 60 * 1000
const JOBS_TOTAL = 4
const JOBS_PER_DEVICE = 2
const JOBS_WAIT_MS = 30000
const JOBS_QUEUE_PER_DEVICE = 50

const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' }
const LANGS = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'jsx', ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'tsx',
  json: 'json', jsonc: 'json', jsonl: 'json', md: 'markdown', markdown: 'markdown', mdx: 'markdown', html: 'html', htm: 'html', xml: 'xml',
  svg: 'xml', css: 'css', scss: 'scss', less: 'less', py: 'python', rb: 'ruby', go: 'go', rs: 'rust', java: 'java', kt: 'kotlin',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell',
  psm1: 'powershell', bat: 'bat', cmd: 'bat', sql: 'sql', yaml: 'yaml', yml: 'yaml', toml: 'toml', ini: 'ini', cfg: 'ini', swift: 'swift',
  lua: 'lua', r: 'r', dart: 'dart', vue: 'vue', svelte: 'svelte', dockerfile: 'dockerfile', makefile: 'makefile', txt: 'text', log: 'text', csv: 'csv',
}
const HOW = { Read: 'read', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Write: 'write' }
const DEVICE_NAME = /^\s*(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(\..*)?$/i

class FileError extends Error {
  constructor(message, status) { super(message); this.status = status || 403 }
}
const NOT_ALLOWED = 'That file can’t be opened from a device.'
const NOT_THERE = 'That file isn’t there any more.'
const BUSY = 'The PC is busy with other files. Try again in a moment.'
const refuse = () => new FileError(NOT_ALLOWED, 403)

function key(p) {
  let k = path.resolve(p)
  if (FOLD) k = k.toLowerCase()
  if (k.length > path.parse(k).root.length) k = k.replace(/[\\/]+$/, '')
  return k
}
function inside(p, dir) {
  if (p === dir) return true
  const d = dir.endsWith(path.sep) ? dir : dir + path.sep
  return p.startsWith(d)
}

function shapeOk(p) {
  if (typeof p !== 'string' || !p || p.length > 4096) return null
  if (p.includes('\0')) return null
  if (WIN) {
    if (/^[\\/]{2}/.test(p)) return null
    if (!/^[A-Za-z]:[\\/]/.test(p)) return null
    if (p.indexOf(':', 2) !== -1) return null
    if (/[<>"|?*\x01-\x1f]/.test(p)) return null
    for (const seg of p.slice(3).split(/[\\/]+/)) {
      if (!seg || seg === '.' || seg === '..') continue
      if (/[. ]$/.test(seg)) return null
      if (DEVICE_NAME.test(seg)) return null
    }
  } else if (!p.startsWith('/')) return null
  return path.resolve(p)
}

function real(p) {
  try { return fs.realpathSync.native(p) } catch { return null }
}
function deviceForm(p) {
  const s = p.replace(/\//g, '\\')
  if (!/^\\\\[?.]\\/.test(s)) return s
  if (/^\\\\[?.]\\unc\\/i.test(s)) return '\\\\' + s.slice(8)
  if (/^\\\\[?.]\\[a-z]:\\/i.test(s)) return s.slice(4)
  return null
}
function shareOf(p) {
  const m = /^\\\\([^\\]+)\\([^\\]+)(\\|$)/.exec(p)
  return m ? ('\\\\' + m[1] + '\\' + m[2]).toLowerCase() : null
}
function realish(p) {
  const r = real(p)
  if (r) return r
  const parent = path.dirname(p)
  if (parent === p) return null
  const rp = realish(parent)
  return rp ? path.join(rp, path.basename(p)) : null
}

function deniedName(name) {
  const n = FOLD ? name.toLowerCase() : name
  if (n === '.env') return true
  if (n.startsWith('.env.')) return n !== '.env.example' && n !== '.env.sample'
  if (['.credentials.json', '.npmrc', '.pypirc', '.netrc', '_netrc', '.git-credentials', '.claude.json', '.pgpass', '.htpasswd',
    '.yarnrc', '.yarnrc.yml', '.s3cfg', '.boto', '.dockercfg', 'masterkey', 'credentials'].includes(n)) return true
  if (/^credentials.*\.json$/.test(n)) return true
  if (/^credentials([._-].*)?\.(toml|ya?ml|xml|ini|cfg|conf|txt)$/.test(n)) return true
  if (/^secrets\.[^.]+$/.test(n)) return true
  if (/\.(pem|key|p12|pfx|kdbx|ppk|jks|keystore|enc)$/.test(n)) return true
  if (/^id_(rsa|dsa|ecdsa|ed25519|xmss)/.test(n)) return true
  if (/^id_[^.]+$/.test(n)) return true
  if (/^\.claude\.json\./.test(n)) return true
  return false
}

const EDITOR_SETTINGS = ['Code', 'Code - Insiders', 'Cursor', 'Windsurf', 'VSCodium']

function vscodeSwitcherRoot(home, appData) {
  const dirs = WIN ? EDITOR_SETTINGS.map((e) => path.join(appData, e, 'User'))
    : process.platform === 'darwin' ? EDITOR_SETTINGS.map((e) => path.join(home, 'Library', 'Application Support', e, 'User'))
      : [path.join(home, '.config', 'Code', 'User')]
  const out = []
  for (const d of dirs) {
    let text
    try { text = fs.readFileSync(path.join(d, 'settings.json'), 'utf8') } catch { continue }
    const m = /"claudeswitcher\.root"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(text)
    if (!m) continue
    let v
    try { v = JSON.parse('"' + m[1] + '"').trim() } catch { continue }
    if (!v) continue
    out.push(v === '~' || /^~[\\/]/.test(v) ? path.join(home, v.slice(1)) : v)
  }
  return out
}

class Jobs {
  constructor(o) {
    const c = o || {}
    this.total = c.total || JOBS_TOTAL
    this.perDevice = c.perDevice || JOBS_PER_DEVICE
    this.waitMs = c.waitMs || JOBS_WAIT_MS
    this.maxQueued = c.maxQueued || JOBS_QUEUE_PER_DEVICE
    this.busy = 0
    this.byDevice = new Map()
    this.queue = []
  }
  free(dev) { return this.busy < this.total && (this.byDevice.get(dev) || 0) < this.perDevice }
  take(dev) {
    this.busy++
    this.byDevice.set(dev, (this.byDevice.get(dev) || 0) + 1)
    let done = false
    return () => {
      if (done) return
      done = true
      this.busy--
      const n = this.byDevice.get(dev) - 1
      if (n > 0) this.byDevice.set(dev, n); else this.byDevice.delete(dev)
      this.next()
    }
  }
  next() {
    for (let i = 0; i < this.queue.length && this.busy < this.total; i++) {
      const w = this.queue[i]
      if (!this.free(w.dev)) continue
      this.queue.splice(i--, 1)
      clearTimeout(w.timer)
      w.resolve(this.take(w.dev))
    }
  }
  acquire(device) {
    const dev = device == null ? '-' : String(device)
    if (this.free(dev) && !this.queue.some((w) => w.dev === dev)) return Promise.resolve(this.take(dev))
    if (this.queue.filter((w) => w.dev === dev).length >= this.maxQueued) return Promise.reject(new FileError(BUSY, 503))
    return new Promise((resolve, reject) => {
      const w = { dev, resolve }
      w.timer = setTimeout(() => {
        const i = this.queue.indexOf(w)
        if (i !== -1) this.queue.splice(i, 1)
        reject(new FileError(BUSY, 503))
      }, this.waitMs)
      this.queue.push(w)
    })
  }
  async run(device, fn) {
    const release = await this.acquire(device)
    try { return await fn() } finally { release() }
  }
}

class Files {
  constructor(o) {
    this.chat = o.chat
    this.extraRoots = o.extraRoots || []
    const env = o.env || process.env
    this.home = real(o.home || os.homedir()) || path.resolve(o.home || os.homedir())
    const h = key(this.home)
    this.homeKey = h
    const under = (...parts) => key(path.join(this.home, ...parts))
    const own = (p) => {
      if (typeof p !== 'string' || !p.trim() || !path.isAbsolute(p.trim())) return null
      const k = key(real(p.trim()) || p.trim())
      return inside(h, k) ? null : k
    }
    const uniq = (list) => [...new Set(list.filter(Boolean))]
    const appData = !o.home && env.APPDATA ? env.APPDATA : path.join(this.home, 'AppData', 'Roaming')
    this.claudeDirs = uniq([under('.claude'), own(env.CLAUDE_CONFIG_DIR)].concat((o.claudeDirs || []).map(own)))
    this.switcherDirs = uniq([under('.claude-switcher'), own(env.CLAUDE_SWITCHER_ROOT)]
      .concat(vscodeSwitcherRoot(this.home, appData).map(own), (o.switcherRoots || []).map(own)))
    this.hubDirs = uniq([under('.claude-hub'), own(o.hubDir), own(env.CLAUDE_HUB_HOME)])
    this.hubOpen = this.hubDirs.flatMap((d) => [path.join(d, 'uploads'), path.join(d, 'playground')])
    this.denyDirs = ['.ssh', '.aws', '.azure', '.config/gh', '.docker', '.gnupg', '.kube', '.config/gcloud', '.terraform.d', '.vercel',
      '.config/configstore', '.password-store', '.cargo/credentials', '.cargo/credentials.toml',
      'AppData/Roaming/GitHub CLI', 'AppData/Roaming/gcloud', 'AppData/Roaming/configstore',
      'AppData/Local/Google/Chrome', 'AppData/Local/Microsoft/Edge', 'AppData/Local/BraveSoftware', 'AppData/Local/Chromium',
      'AppData/Local/Vivaldi', 'AppData/Roaming/Mozilla', 'AppData/Roaming/Opera Software', 'AppData/Local/Microsoft/Credentials',
      'AppData/Roaming/Microsoft/Credentials', 'AppData/Roaming/Microsoft/Protect', '.mozilla', '.config/google-chrome', '.config/chromium',
      'Library/Application Support/Google/Chrome', 'Library/Keychains', 'Library/Application Support/Microsoft Edge',
      'Library/Application Support/BraveSoftware', 'Library/Application Support/Chromium', 'Library/Application Support/Vivaldi',
      'Library/Application Support/Firefox', 'Library/Application Support/com.operasoftware.Opera', 'Library/Safari', 'Library/Cookies',
      'Library/Application Support/Awaydesk', 'Library/Application Support/gcloud', 'Library/Application Support/GitHub CLI',
      'Library/Application Support/Google', 'Library/Application Support/Arc', 'Library/Application Support/Microsoft Edge Beta',
      'Library/Application Support/Microsoft Edge Dev', 'Library/Application Support/Microsoft Edge Canary',
      'Library/Application Support/com.operasoftware.OperaGX'].map((d) => under(d)).concat(this.switcherDirs, this.hubDirs)
    this.gitTimeoutMs = o.gitTimeoutMs || GIT_TIMEOUT_MS
    const trees = []
    const sys = []
    const open = []
    this.appSupport = null
    if (WIN) {
      for (const v of [env.SystemRoot || 'C:\\Windows', env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
        env.ProgramW6432, env.ProgramData || 'C:\\ProgramData', path.join(this.home, 'AppData')]) if (v) trees.push(key(v))
      if (!o.home) for (const v of [env.APPDATA, env.LOCALAPPDATA]) if (v) trees.push(key(v))
    } else {
      if (process.platform === 'darwin') {
        trees.push(key(path.join(this.home, 'Library')))
        open.push(under('Library', 'CloudStorage'), under('Library', 'Mobile Documents'))
        this.appSupport = under('Library', 'Application Support')
      }
      for (const v of ['/bin', '/boot', '/dev', '/etc', '/lib', '/proc', '/sbin', '/sys', '/usr', '/var', '/System', '/Library', '/Applications']) sys.push(key(v))
    }
    this.sysTrees = uniq(trees)
    this.sysOpen = open
    this.sysDirs = sys
    this.browserDirs = new Map()
    this.touchCache = new Map()
    this.touchBusy = new Map()
    this.secretDirs = new Map()
    this.secretIno = null
  }

  secretDir(dir) {
    const k = path.resolve(dir)
    const now = Date.now()
    const c = this.secretDirs.get(k)
    if (c && now - c.at < SECRET_DIR_TTL_MS) return c.yes
    let yes = false
    try {
      for (const n of fs.readdirSync(path.resolve(dir))) {
        const l = n.toLowerCase()
        if (l === 'masterkey' || l.endsWith('.enc')) { yes = true; break }
      }
    } catch {  }
    if (this.secretDirs.size > 5000) this.secretDirs.clear()
    this.secretDirs.set(k, { at: now, yes })
    return yes
  }

  inSysTree(k) {
    if (!this.sysTrees.some((t) => inside(k, t))) return false
    return !this.sysOpen.some((o) => k !== o && inside(k, o))
  }

  browserDir(dir) {
    const k = path.resolve(dir)
    const now = Date.now()
    const c = this.browserDirs.get(k)
    if (c && now - c.at < SECRET_DIR_TTL_MS) return c.yes
    let yes = false
    try { yes = fs.statSync(path.join(path.resolve(dir), 'Local State')).isFile() } catch {  }
    if (this.browserDirs.size > 5000) this.browserDirs.clear()
    this.browserDirs.set(k, { at: now, yes })
    return yes
  }

  denied(p) {
    const k = key(p)
    for (const d of this.denyDirs) {
      if (!inside(k, d)) continue
      if (this.hubDirs.includes(d) && this.hubOpen.some((a) => inside(k, a))) continue
      return true
    }
    for (const c of this.claudeDirs) {
      if (!inside(k, c) || k === c) continue
      const rest = k.slice(c.length + 1).split(path.sep)
      const ok = (rest[0] === 'plans') || (rest[0] === 'projects' && rest.length >= 4 && rest[2] === 'memory')
      if (!ok) return true
    }
    const segs = k.split(path.sep)
    if (segs.some((s) => s === '.git')) return true
    if (segs.some((s) => s === 'user data') && inside(k, key(path.join(this.home, 'AppData')))) return true
    if (this.appSupport && k !== this.appSupport && inside(k, this.appSupport)) {
      const rest = k.slice(this.appSupport.length + 1).split(path.sep)
      if (rest.some((s) => s.toLowerCase() === 'user data')) return true
      for (let d = path.resolve(p), i = rest.length; i > 0; d = path.dirname(d), i--) if (this.browserDir(d)) return true
    }
    if (deniedName(path.basename(p))) return true
    for (let d = path.dirname(path.resolve(p)); ; d = path.dirname(d)) {
      if (this.secretDir(d)) return true
      if (path.dirname(d) === d) break
    }
    return false
  }

  tooBroad(r) {
    const k = key(r)
    if (k === key(path.parse(k).root)) return true
    if (inside(this.homeKey, k)) return true
    if (this.sysDirs.includes(k)) return true
    if (this.inSysTree(k) || this.sysOpen.includes(k)) return true
    if (WIN && /^[a-z]:\\(windows|program files[^\\]*|programdata)(\\|$)/.test(k)) return true
    if (this.claudeDirs.includes(k)) return true
    if (this.secretDir(r)) return true
    return this.denied(r)
  }

  gitPlaceForm(p, base) {
    if (typeof p !== 'string' || !p || p.includes('\0')) return null
    if (!WIN) return p
    const s = deviceForm(p)
    if (!s) return null
    if (!s.startsWith('\\\\')) return /^[a-z]:\\/i.test(s) ? s : null
    const share = shareOf(s)
    const b = typeof base === 'string' ? deviceForm(base) : null
    if (!share || !b || shareOf(b) !== share) return null
    const ids = this.anchorIds()
    for (let cur = s; ;) {
      let st
      try { st = fs.statSync(cur, { bigint: true }) } catch { return null }
      const a = st.ino ? ids.get(st.ino) : null
      if (a) return path.join(a, path.relative(cur, s))
      const up = path.dirname(cur)
      if (up === cur) break
      cur = up
    }
    return s
  }

  anchorIds() {
    const now = Date.now()
    if (this.anchors && now - this.anchors.at < SECRET_DIR_TTL_MS) return this.anchors.ids
    const ids = new Map()
    for (const d of [this.home].concat(this.claudeDirs, this.denyDirs, this.sysTrees)) {
      try { const st = fs.statSync(d, { bigint: true }); if (st.ino && !ids.has(st.ino)) ids.set(st.ino, d) } catch {  }
    }
    this.anchors = { at: now, ids }
    return ids
  }

  gitPlaceOk(p, base) {
    const f = this.gitPlaceForm(p, base)
    if (!f) return false
    p = f
    const k = key(p)
    if (this.sysDirs.includes(k) || this.inSysTree(k) || this.sysOpen.includes(k)) return false
    if (WIN && /^[a-z]:\\(windows|program files[^\\]*|programdata)(\\|$)/.test(k)) return false
    if (this.claudeDirs.includes(k) || this.secretDir(p)) return false
    return !this.denied(p)
  }

  roots(chatId) {
    const c = this.chat(chatId)
    if (!c) return null
    const out = []
    const add = (p, label) => {
      if (typeof p !== 'string' || !p) return
      const r = real(p)
      if (!r || this.tooBroad(r)) return
      try { if (!fs.statSync(r).isDirectory()) return } catch { return }
      const k = key(r)
      if (out.some((x) => x.key === k)) return
      out.push({ path: r, label: label || path.basename(r) || r, key: k })
    }
    add(c.cwd)
    for (const x of this.extraRoots) add(x.path, x.label)
    return out
  }

  inHub(p) {
    if (typeof p !== 'string' || !p) return false
    const ks = [key(path.resolve(p))]
    const r = real(p)
    if (r) ks.push(key(r))
    return ks.some((k) => this.hubDirs.some((d) => inside(k, d)))
  }

  ownFolder(chatId, o) {
    const c = this.chat(chatId)
    const r = c && typeof c.cwd === 'string' && c.cwd ? real(c.cwd) : null
    if (!r) return null
    if (o && o.scripts && (this.inHub(r) || this.inHub(c.cwd))) throw new FileError('Scripts don’t run in the hub’s own folders.')
    const roots = this.roots(chatId)
    return roots && roots[0] && roots[0].key === key(r) ? roots[0].path : null
  }

  async touchedAll(chatId) {
    const c = this.chat(chatId)
    if (!c) return null
    if (!c.file) return []
    const file = c.file
    const prev = this.touchBusy.get(file) || Promise.resolve()
    const job = prev.then(() => this.readTouches(file, c.cwd))
    const tail = job.catch(() => {})
    this.touchBusy.set(file, tail)
    try { return await job } finally { if (this.touchBusy.get(file) === tail) this.touchBusy.delete(file) }
  }
  async readTouches(file, cwd) {
    let st
    try { st = await fsp.stat(file) } catch { return [] }
    let t = this.touchCache.get(file)
    if (!t || st.size < t.offset) t = { offset: 0, rest: '', decoder: new StringDecoder('utf8'), map: new Map(), pending: new Map() }
    if (st.size > t.offset) {
      let fh
      try { fh = await fsp.open(file, 'r') } catch { fh = null }
      if (fh) {
        try {
          while (t.offset < st.size) {
            const len = Math.min(TRANSCRIPT_CHUNK, st.size - t.offset)
            const buf = Buffer.alloc(len)
            const { bytesRead: n } = await fh.read(buf, 0, len, t.offset)
            if (n <= 0) break
            t.offset += n
            const lines = (t.rest + t.decoder.write(buf.subarray(0, n))).split('\n')
            t.rest = lines.pop()
            if (t.rest.length > 64 * 1024 * 1024) t.rest = ''
            for (const l of lines) this.noteTouch(l, cwd, t)
          }
        } finally { await fh.close() }
      }
    }
    this.touchCache.set(file, t)
    return [...t.map.values()].sort((a, b) => b.at - a.at)
  }
  noteTouch(line, cwd, t) {
    const asks = line.includes('"tool_use"')
    const answers = line.includes('"tool_result"')
    if (!asks && !answers) return
    let r
    try { r = JSON.parse(line) } catch { return }
    const content = r && r.message && Array.isArray(r.message.content) ? r.message.content : []
    if (r.type === 'assistant' && asks) {
      const at = Date.parse(r.timestamp) || 0
      for (const b of content) {
        if (!b || b.type !== 'tool_use' || typeof b.id !== 'string' || !HOW[b.name] || !b.input) continue
        let p = b.input.file_path || b.input.notebook_path
        if (typeof p !== 'string' || !p || p.includes('\0') || p.length > 4096) continue
        if (!path.isAbsolute(p)) { if (!cwd) continue; p = path.resolve(cwd, p) } else p = path.resolve(p)
        t.pending.set(b.id, { path: p, at, how: HOW[b.name] })
        if (t.pending.size > MAX_PENDING) t.pending.delete(t.pending.keys().next().value)
      }
    } else if (r.type === 'user' && answers) {
      for (const b of content) {
        if (!b || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
        const u = t.pending.get(b.tool_use_id)
        if (!u) continue
        t.pending.delete(b.tool_use_id)
        if (b.is_error) continue
        const k = key(u.path)
        const had = t.map.get(k)
        if (had && had.at > u.at) continue
        t.map.delete(k)
        t.map.set(k, u)
        if (t.map.size > MAX_TOUCHED_KEPT) t.map.delete(t.map.keys().next().value)
      }
    }
  }

  async reach(chatId, r, roots, o) {
    const k = key(r)
    const root = roots.find((x) => inside(k, x.key))
    if (root) return root
    if (o && o.dir) return null
    const touched = (await this.touchedAll(chatId)) || []
    const base = path.basename(k)
    for (const t of touched) if (key(t.path) === k) return true
    for (const t of touched) {
      const b = path.basename(key(t.path))
      if (b !== base && !b.includes('~')) continue
      const tr = real(t.path)
      if (tr && key(tr) === k) return true
    }
    return null
  }

  async check(chatId, p, opts) {
    const o = opts || {}
    const roots = this.roots(chatId)
    if (!roots) throw new FileError('That chat isn’t known.', 404)
    if (!WIN && typeof p === 'string' && /^~\/./.test(p)) p = path.join(this.home, p.slice(2))
    const asked = shapeOk(p)
    if (!asked) throw refuse()
    if (this.denied(asked)) throw refuse()
    let r = real(asked)
    if (!r && o.missingOk) r = realish(asked)
    if (!r) {
      const near = realish(asked)
      const may = near && !this.denied(near) && await this.reach(chatId, near, roots, o)
      throw may ? new FileError(NOT_THERE, 404) : refuse()
    }
    if (this.denied(r)) throw refuse()
    const root = await this.reach(chatId, r, roots, o)
    if (!root) throw refuse()
    return { asked, real: r, roots, root: root === true ? null : root }
  }

  async open(chatId, p, opts) {
    const o = opts || {}
    const c = await this.check(chatId, p, o)
    let fd
    try { fd = fs.openSync(c.real, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0)) } catch (e) {
      throw e && e.code === 'ENOENT' ? new FileError(NOT_THERE, 404) : refuse()
    }
    try {
      const a = fs.fstatSync(fd, { bigint: true })
      const again = real(c.asked)
      if (!again || this.denied(again)) throw refuse()
      const root = await this.reach(chatId, again, c.roots, o)
      if (!root) throw refuse()
      let b
      try {
        const fd2 = fs.openSync(again, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
        try { b = fs.fstatSync(fd2, { bigint: true }) } finally { fs.closeSync(fd2) }
      } catch { throw refuse() }
      if (b.ino !== a.ino || b.dev !== a.dev) throw refuse()
      if (a.isFile() && a.nlink > 1n) {
        if (root === true) throw refuse()
        let s
        try { s = fs.statSync(again, { bigint: true }) } catch { throw refuse() }
        if ((await this.secretInodes()).has(s.dev + ':' + s.ino)) throw refuse()
      }
      return { fd, real: again, size: Number(a.size), mtime: Number(a.mtimeMs), isFile: a.isFile(), root: root === true ? null : root }
    } catch (e) { try { fs.closeSync(fd) } catch {  } throw e }
  }

  async secretInodes() {
    const now = Date.now()
    if (this.secretIno && now - this.secretIno.at < SECRET_INODES_TTL_MS) return this.secretIno.set
    if (this.secretInoJob) return this.secretInoJob
    this.secretInoJob = (async () => {
      const set = new Set()
      let left = 5000
      const walk = async (dir, depth) => {
        let names
        try { names = await fsp.readdir(dir, { withFileTypes: true }) } catch { return }
        for (const d of names) {
          if (left-- <= 0) return
          const p = path.join(dir, d.name)
          if (d.isDirectory()) { if (depth > 0) await walk(p, depth - 1); continue }
          try { const s = await fsp.stat(p, { bigint: true }); if (s.isFile()) set.add(s.dev + ':' + s.ino) } catch {  }
        }
      }
      const dirs = ['.ssh', '.aws', '.azure', '.config/gh', '.docker', '.gnupg', '.kube', '.config/gcloud', '.terraform.d', '.vercel',
        'AppData/Roaming/GitHub CLI', 'AppData/Roaming/gcloud'].map((d) => path.join(this.home, d)).concat(this.switcherDirs, this.hubDirs)
      for (const d of dirs) await walk(d, 3)
      for (const c of this.claudeDirs) await walk(c, 0)
      for (const f of [path.join(this.home, '.claude.json'), path.join(this.home, '.git-credentials'), path.join(this.home, '.npmrc'), path.join(this.home, '.netrc')]) {
        try { const s = await fsp.stat(f, { bigint: true }); set.add(s.dev + ':' + s.ino) } catch {  }
      }
      this.secretIno = { at: Date.now(), set }
      return set
    })()
    try { return await this.secretInoJob } finally { this.secretInoJob = null }
  }

  async fileRoots(chatId) {
    const roots = this.roots(chatId)
    if (!roots) throw new FileError('That chat isn’t known.', 404)
    const touched = ((await this.touchedAll(chatId)) || []).slice(0, MAX_TOUCHED).map((t) => {
      const d = !shapeOk(t.path) || this.denied(t.path) || (real(t.path) && this.denied(real(t.path)))
      return Object.assign({ path: t.path, at: t.at, how: t.how }, d ? { denied: true } : {})
    })
    return { roots: roots.map((x) => ({ path: x.path, label: x.label })), touched }
  }

  async fileList(chatId, dir) {
    const roots = this.roots(chatId)
    if (!roots) throw new FileError('That chat isn’t known.', 404)
    if (dir == null || dir === '') { if (!roots.length) throw new FileError('This chat has no folder to show.', 404); dir = roots[0].path }
    const { real: r, root } = await this.check(chatId, dir, { dir: true })
    let st
    try { st = await fsp.stat(r) } catch { throw new FileError(NOT_THERE, 404) }
    if (!st.isDirectory()) throw new FileError('That isn’t a folder.', 400)
    const names = []
    let cut = false
    try {
      const d = await fsp.opendir(r)
      for await (const e of d) {
        if (names.length >= MAX_SCANNED) { cut = true; break }
        names.push(e)
      }
    } catch { throw new FileError('That folder can’t be read.', 403) }
    const typed = await Promise.all(names.map(async (d) => {
      if (d.isDirectory()) return { d, dir: true }
      if (!d.isSymbolicLink()) return { d, dir: false }
      try { return { d, dir: (await fsp.stat(path.join(r, d.name))).isDirectory() } } catch { return { d, dir: false } }
    }))
    const byName = (a, b) => a.d.name.localeCompare(b.d.name, undefined, { sensitivity: 'base', numeric: true })
    const sorted = typed.filter((x) => x.dir).sort(byName).concat(typed.filter((x) => !x.dir).sort(byName))
    if (sorted.length > MAX_ENTRIES) cut = true
    const entries = await Promise.all(sorted.slice(0, MAX_ENTRIES).map(async ({ d, dir: isD }) => {
      const p = path.join(r, d.name)
      const e = { name: d.name, path: p, kind: isD ? 'dir' : 'file', size: 0, mtime: 0 }
      try { const s = await fsp.stat(p); e.size = isD ? 0 : s.size; e.mtime = s.mtimeMs } catch {  }
      let deny = !shapeOk(p) || this.denied(p)
      if (!deny && d.isSymbolicLink()) {
        let rr = null
        try { rr = await realAsync(p) } catch {  }
        deny = !rr || this.denied(rr) || !roots.some((x) => inside(key(rr), x.key))
      }
      if (deny) e.denied = true
      if (isD && /^(node_modules|\.git)$/i.test(d.name)) e.heavy = true
      return e
    }))
    const up = path.dirname(r)
    const parent = up !== r && root && inside(key(up), root.key) ? up : null
    return Object.assign({ dir: r, parent, entries }, cut ? { cut: true } : {})
  }

  async fileRead(chatId, p, from, to) {
    const h = await this.open(chatId, p)
    try {
      if (!h.isFile) throw new FileError('That isn’t a file.', 400)
      const r = h.real
      const ext = path.extname(r).toLowerCase()
      const base = { path: r, size: h.size, mtime: h.mtime, lang: langOf(r) }
      if (IMAGES[ext]) return Object.assign(base, { image: true, lines: { from: 0, to: 0, total: 0 }, text: '' })
      const head = await readAt(h.fd, Math.min(8000, h.size), 0)
      if (looksBinary(head)) return Object.assign(base, { binary: true, lines: { from: 0, to: 0, total: 0 }, text: '' })
      if (h.size <= WHOLE_BYTES) {
        const text = (await readAt(h.fd, h.size, 0)).toString('utf8').replace(/^\uFEFF/, '')
        const total = text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0
        return Object.assign(base, { lines: { from: total ? 1 : 0, to: total, total }, text })
      }
      const f = Math.max(1, Math.floor(Number(from) || 1))
      let t = Math.floor(Number(to) || f + DEFAULT_LINES - 1)
      if (t < f) t = f
      if (t - f + 1 > DEFAULT_LINES * 5) t = f + DEFAULT_LINES * 5 - 1
      const got = await readLines(h.fd, f, t, h.size <= COUNT_ALL_BYTES)
      return Object.assign(base, { lines: { from: got.from, to: got.to, total: got.total }, text: got.text, cut: true })
    } finally { try { fs.closeSync(h.fd) } catch {  } }
  }

  async forDownload(chatId, p, download) {
    const h = await this.open(chatId, p)
    try {
      if (!h.isFile) throw new FileError('That isn’t a file.', 400)
      if (h.size > HTTP_MAX_BYTES) throw new FileError('That file is too big to send to the device.', 413)
    } catch (e) { try { fs.closeSync(h.fd) } catch {  } throw e }
    const ext = path.extname(h.real).toLowerCase()
    const type = IMAGES[ext] || (ext === '.svg' ? 'image/svg+xml' : 'application/octet-stream')
    const inline = !!IMAGES[ext] && !download
    return { fd: h.fd, real: h.real, size: h.size, type, inline, name: path.basename(h.real) }
  }

  async gitRoot(chatId, root) {
    const { real: r } = await this.check(chatId, root, { dir: true })
    try { if (!(await fsp.stat(r)).isDirectory()) throw new Error() } catch { throw new FileError('That isn’t a folder.', 400) }
    return r
  }

  async gitChanges(chatId, root) {
    const r = await this.gitRoot(chatId, root)
    const g = await gitIn(r, this.gitTimeoutMs, this)
    const top = await g.top()
    const st = await g.run(['status', '--porcelain=v1', '-z', '--branch', '--untracked-files=all', '--ignore-submodules=all', '--', '.'])
    const parts = st.split('\0')
    let branch = null
    let ahead = 0
    let behind = 0
    const files = []
    for (let i = 0; i < parts.length; i++) {
      const e = parts[i]
      if (!e) continue
      if (e.startsWith('## ')) {
        const h = e.slice(3)
        branch = h.startsWith('HEAD (no branch)') ? null : h.replace(/^(No commits yet on |Initial commit on )/, '').split('...')[0].split(' ')[0] || null
        const a = /ahead (\d+)/.exec(h)
        const b = /behind (\d+)/.exec(h)
        ahead = a ? Number(a[1]) : 0
        behind = b ? Number(b[1]) : 0
        continue
      }
      const xy = e.slice(0, 2)
      const rel = e.slice(3)
      if (xy === '!!') continue
      let status = 'M'
      if (xy === '??') status = '?'
      else if (xy.includes('R') || xy.includes('C')) { status = 'R'; i++ }
      else if (xy.includes('D')) status = 'D'
      else if (xy.includes('A')) status = 'A'
      files.push({ rel, status })
    }
    const counts = new Map()
    let ns = ''
    const diffArgs = ['--numstat', '-z', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--', '.']
    try { ns = await g.run(['diff', 'HEAD'].concat(diffArgs)) } catch {
      try { ns = await g.run(['diff', '--cached'].concat(diffArgs)) } catch { ns = '' }
    }
    for (const rec of ns.split('\0')) {
      const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(rec)
      if (m) counts.set(m[3], { added: m[1] === '-' ? 0 : Number(m[1]), removed: m[2] === '-' ? 0 : Number(m[2]), binary: m[1] === '-' })
    }
    const budget = { left: COUNT_BUDGET_BYTES }
    const out = []
    const shown = files.slice(0, MAX_ENTRIES)
    const kept = await g.filtered(shown.filter((f) => f.status !== '?').map((f) => path.resolve(top, f.rel)))
    for (const f of shown) {
      const abs = path.resolve(top, f.rel)
      const c = counts.get(f.rel)
      const by = kept.get(abs)
      let added = c && !by ? c.added : 0
      const removed = c && !by ? c.removed : 0
      const deny = !shapeOk(abs) || this.denied(abs)
      if (f.status === '?') added = deny ? 0 : await this.countLines(abs, r, budget)
      out.push(Object.assign({ path: f.rel, abs, status: f.status, added, removed }, deny ? { denied: true } : {}, c && c.binary ? { binary: true } : {}, by ? { filter: by } : {}))
    }
    return Object.assign({ root: r, top, branch, ahead, behind, files: out }, files.length > MAX_ENTRIES ? { cut: true } : {})
  }

  async countLines(abs, within, budget) {
    let ls
    try { ls = await fsp.lstat(abs, { bigint: true }) } catch { return 0 }
    if (!ls.isFile()) return 0
    const size = Number(ls.size)
    if (size > MAX_UNTRACKED_BYTES || size > budget.left) return null
    let rr
    try { rr = await realAsync(abs) } catch { return 0 }
    if (this.denied(rr) || !inside(key(rr), key(within))) return 0
    let fh
    try { fh = await fsp.open(abs, 'r') } catch { return 0 }
    try {
      const a = await fh.stat({ bigint: true })
      if (a.ino !== ls.ino || !a.isFile()) return 0
      const len = Math.min(Number(a.size), MAX_UNTRACKED_BYTES)
      budget.left -= len
      const buf = Buffer.alloc(len)
      const { bytesRead } = await fh.read(buf, 0, len, 0)
      const b = buf.subarray(0, bytesRead)
      if (!b.length || looksBinary(b.subarray(0, 8000))) return 0
      let n = 0
      let i = -1
      while ((i = b.indexOf(10, i + 1)) !== -1) n++
      return b[b.length - 1] === 10 ? n : n + 1
    } catch { return 0 } finally { await fh.close() }
  }

  async gitDiff(chatId, root, p) {
    const r = await this.gitRoot(chatId, root)
    const g = await gitIn(r, this.gitTimeoutMs, this)
    const top = await g.top()
    if (typeof p !== 'string' || !p) throw refuse()
    const abs = path.isAbsolute(p) ? p : path.join(top, p)
    const { real: fr } = await this.check(chatId, abs, { missingOk: true })
    if (!inside(key(fr), key(r))) throw refuse()
    let isDir = false
    try { isDir = (await fsp.stat(fr)).isDirectory() } catch {  }
    if (isDir) throw refuse()
    const rel = path.relative(real(top) || top, fr).split(path.sep).join('/')
    const st = await g.run(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=all', '--', fr])
    if (st.startsWith('?? ')) {
      const h = await this.open(chatId, fr)
      let text
      try {
        if (!h.isFile || !inside(key(h.real), key(r))) throw refuse()
        if (h.size > MAX_UNTRACKED_BYTES) return { path: rel, hunks: [], binary: true }
        const buf = await readAt(h.fd, h.size, 0)
        if (looksBinary(buf.subarray(0, 8000))) return { path: rel, hunks: [], binary: true }
        text = buf.toString('utf8')
      } finally { try { fs.closeSync(h.fd) } catch {  } }
      const lines = text.split('\n')
      if (lines[lines.length - 1] === '') lines.pop()
      const cut = lines.length > MAX_DIFF_LINES
      const shown = lines.slice(0, MAX_DIFF_LINES).map((l) => '+' + l.replace(/\r$/, ''))
      return Object.assign({ path: rel, hunks: shown.length ? [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines: shown }] : [] }, cut ? { cut: true } : {})
    }
    const by = (await g.filtered([fr])).get(fr)
    if (by) return { path: rel, hunks: [], filter: by, note: g.note(by) }
    let d
    const args = ['--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '-U3', '--', fr]
    try { d = await g.run(['diff', 'HEAD'].concat(args)) } catch {
      d = await g.run(['diff', '--cached'].concat(args))
    }
    if (!onlyFiles(d, [rel])) throw refuse()
    return Object.assign({ path: rel }, parseDiff(d))
  }
}

function onlyFiles(d, names) {
  const ok = new Set()
  const k = (s) => (FOLD ? s.toLowerCase() : s)
  for (const a of names) for (const b of names) ok.add(k('diff --git a/' + a + ' b/' + b))
  for (const l of d.split('\n')) {
    if (l.startsWith('diff --git ') && !ok.has(k(l.replace(/\r$/, '')))) return false
  }
  return true
}

function parseDiff(d) {
  const hunks = []
  let h = null
  let n = 0
  let cut = false
  let binary = false
  let headers = 0
  for (const l of d.split('\n')) {
    if (l.startsWith('diff --git ') && ++headers > 1) break
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l)
    if (m) {
      h = { oldStart: Number(m[1]), oldLines: m[2] == null ? 1 : Number(m[2]), newStart: Number(m[3]), newLines: m[4] == null ? 1 : Number(m[4]), lines: [] }
      hunks.push(h)
      continue
    }
    if (!h) { if (/^Binary files /.test(l)) binary = true; continue }
    if (l[0] === '+' || l[0] === '-' || l[0] === ' ' || l[0] === '\\') {
      if (n >= MAX_DIFF_LINES) { cut = true; continue }
      h.lines.push(l.replace(/\r$/, ''))
      n++
    }
  }
  return Object.assign({ hunks }, cut ? { cut: true } : {}, binary ? { binary: true } : {})
}

async function gitIn(cwd, timeout, files) {
  const gr = require('./gitrun')
  const exe = gr.findGit()
  const raw = (args, cap, config) => gr.runGit({ exe, cwd, args, cap: cap || GIT_MAX_OUTPUT, timeoutMs: timeout || GIT_TIMEOUT_MS, config })
  const repo = await gr.openRepo(raw, cwd, files)
  const run = async (args) => {
    const r = await raw(args, GIT_MAX_OUTPUT, repo.config)
    if (r.cut) throw new FileError('There are too many changes to show.', 413)
    return r.out
  }
  const filtered = (paths) => gr.filteredPaths((args) => raw(args, GIT_MAX_OUTPUT, repo.config), paths, repo.filters)
  return { run, filtered, note: gr.filterNote, async top() { return repo.top } }
}

function langOf(p) {
  const base = path.basename(p).toLowerCase()
  if (base === 'dockerfile' || base === 'makefile') return base
  const ext = path.extname(base).slice(1)
  return LANGS[ext] || 'text'
}
async function readAt(fd, n, pos) {
  const buf = Buffer.alloc(n)
  let got = 0
  while (got < n) {
    const { bytesRead } = await readAsync(fd, buf, got, n - got, pos + got)
    if (!bytesRead) break
    got += bytesRead
  }
  return buf.subarray(0, got)
}
function looksBinary(buf) {
  if (!buf.length) return false
  if (buf.includes(0)) return true
  let odd = 0
  for (const b of buf) if (b < 9 || (b > 13 && b < 32)) odd++
  return odd / buf.length > 0.1
}
function readLines(fd, from, to, countAll) {
  return new Promise((resolve, reject) => {
    const s = fs.createReadStream(null, { fd, start: 0, autoClose: false, highWaterMark: 1024 * 1024 })
    let line = 1
    let bytes = 0
    const out = []
    let stopped = false
    let endsWithNl = false
    const finish = (total) => {
      const text = Buffer.concat(out).toString('utf8')
      const last = Math.min(to, total == null ? to : total)
      resolve({ from: Math.min(from, last || from), to: last, total, text })
    }
    s.on('data', (chunk) => {
      let i = 0
      while (i < chunk.length) {
        const nl = chunk.indexOf(10, i)
        const end = nl === -1 ? chunk.length : nl + 1
        if (line >= from && line <= to && bytes < MAX_RANGE_BYTES) {
          const piece = chunk.subarray(i, Math.min(end, i + MAX_RANGE_BYTES - bytes))
          out.push(piece)
          bytes += piece.length
        }
        if (nl === -1) { endsWithNl = false; break }
        endsWithNl = true
        line++
        i = end
      }
      if (line > to && !countAll && !stopped) { stopped = true; s.destroy(); finish(null) }
    })
    s.on('error', (e) => { if (!stopped) { stopped = true; reject(e) } })
    s.on('end', () => {
      if (stopped) return
      stopped = true
      finish(endsWithNl ? line - 1 : line)
    })
  }).then((r) => Object.assign(r, { text: r.text.replace(/\n$/, '') }))
}

module.exports = { Files, FileError, Jobs, DEVICE_NAME, shapeOk, deniedName, parseDiff, onlyFiles, looksBinary, key, HTTP_MAX_BYTES }
