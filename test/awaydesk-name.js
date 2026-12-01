const fs = require('fs')
const path = require('path')
const { check, finish } = require('./pipe-helpers')

const ROOT = path.join(__dirname, '..')
const OLD = /remote cc hub|claude hub|\bcc hub\b/i
const SKIP = new Set(['node_modules', '.git', 'dist', '.cache', 'vendor'])
const TEXT = /\.(js|mjs|ts|tsx|css|html|json|webmanifest|md|svg|txt)$/i

function walk(dir, out) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) && !(out.allowDist && e.name === 'dist')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (TEXT.test(e.name)) out.push(p)
  }
  return out
}

function hits(files, allowed) {
  const found = []
  for (const f of files) {
    const rel = path.relative(ROOT, f).replace(/\\/g, '/')
    const ok = allowed && allowed[rel]
    fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
      if (OLD.test(line) && !(ok && ok.test(line))) found.push(rel + ':' + (i + 1) + ': ' + line.trim().slice(0, 120))
    })
  }
  return found
}

const list = (a) => a.slice(0, 5).join(' | ')
const here = (...p) => path.join(ROOT, ...p)

const webSrc = [].concat(walk(here('web', 'src'), []), walk(here('web', 'public'), []), [here('web', 'index.html'), here('web', 'pair.html')])
let h = hits(webSrc)
check('the phone app\'s sources, public files and pages never say Remote CC Hub, Claude Hub or CC Hub', h.length === 0, list(h))

const manifest = JSON.parse(fs.readFileSync(here('web', 'public', 'manifest.webmanifest'), 'utf8'))
check('the web app manifest: name and home-screen short name are Awaydesk', manifest.name === 'Awaydesk' && manifest.short_name === 'Awaydesk', JSON.stringify([manifest.name, manifest.short_name]))
check('the phone app\'s page titles are Awaydesk', /<title>Awaydesk<\/title>/.test(fs.readFileSync(here('web', 'index.html'), 'utf8')) &&
  /<title>Sign in · Awaydesk<\/title>/.test(fs.readFileSync(here('web', 'pair.html'), 'utf8')))

const dist = here('web', 'dist')
const built = fs.existsSync(path.join(dist, 'index.html')) ? walk(dist, Object.assign([], { allowDist: true })) : []
check('the built phone app exists to scan (npm run build)', built.length > 0)
h = hits(built)
check('the files the build made (pages, scripts, manifest, service worker) never say the earlier names', built.length > 0 && h.length === 0, list(h))
const builtManifest = path.join(dist, 'manifest.webmanifest')
check('the built manifest says Awaydesk', fs.existsSync(builtManifest) && JSON.parse(fs.readFileSync(builtManifest, 'utf8')).short_name === 'Awaydesk')
check('the built app does say Awaydesk', built.some((f) => /Awaydesk/.test(fs.readFileSync(f, 'utf8'))))

const hubFiles = walk(here('src'), [])
h = hits(hubFiles, { 'src/inbox.js': /FORMER_NAMES|FORMER_NAME\b|OLD_MARK/, 'src/autostart.js': /FORMER_STARTUP_NAMES/ })
check('the Hub\'s files never say the earlier names, except the lists that clean up an earlier install', h.length === 0, list(h))
const kept = hits(hubFiles).map((x) => x.split(':')[0])
check('the earlier names are kept only in src/inbox.js and src/autostart.js', kept.every((f) => f === 'src/inbox.js' || f === 'src/autostart.js') && kept.length > 0, kept.join())
check('the Hub\'s README and notes name it Awaydesk', hits([here('README.md'), here('docs', 'build-notes.md')].filter((f) => fs.existsSync(f))).length === 0)

const ext = [].concat(walk(here('extension', 'lib'), []), walk(here('extension', 'media'), []), walk(here('extension', 'scripts'), []),
  [here('extension', 'extension.js'), here('extension', 'package.json'), here('extension', 'README.md'), here('extension', 'build.js')])
h = hits(ext)
check('the extension\'s files never say the earlier names', h.length === 0, list(h))

finish()
