const assert = require('assert')
const fs = require('fs')
const http = require('http')
const os = require('os')
const { inTemp } = require('./in-temp')
const path = require('path')
const WebSocket = require('ws')

assert.ok(process.env.CLAUDE_HUB_PHASE3_TEST === '1' && inTemp(os.homedir()), 'run this from test/run.js, with a throwaway home folder')

const { LocalApps, portAllowed, localUrl, webUrl, folderOf, parseNetstat, parseTasklist, debugPortsOf, looksLikeDebugger } = require('../src/localapps')
const { Sharing, headersFor, locationFor, withoutHubCookie, responseHeaders, filterHead, cleanupLeftovers } = require('../src/sharing')
const { Snapshots, pngSize } = require('../src/snapshot')

let passed = 0
let failed = 0
function check(what, ok, extra) {
  if (ok) { passed++; console.log('  ok   ' + what) } else { failed++; console.log('  FAIL ' + what + (extra ? '  <- ' + extra : '')) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms) {
  const end = Date.now() + (ms || 3000)
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(10) }
}
async function refusal(fn) {
  try { await fn(); return null } catch (e) { return e && e.message ? e.message : String(e) }
}
function get(port, p, headers, host) {
  return new Promise((resolve, reject) => {
    http.get({ host: host || '127.0.0.1', port, path: p, headers: headers || {} }, (res) => {
      const parts = []
      res.on('data', (d) => parts.push(d))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
    }).on('error', reject)
  })
}
function fakePng(w, h) {
  const b = Buffer.alloc(33)
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii')
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20)
  return b
}
const HUB = [7311, 7312]
const ME = { name: 'pc.tail.ts.net', login: 'me@example.com', ips: new Set(['127.0.0.1']) }
const identity = async () => ME
const notDebugger = async () => false
const OWNER = { 'Tailscale-User-Login': 'me@example.com' }
const STATUS = { Self: { DNSName: 'pc.tail.ts.net.', HostName: 'PC', UserID: 1, TailscaleIPs: ['100.64.0.1', 'fd7a:115c:a1e0::1'] },
  User: { 1: { LoginName: 'me@example.com' }, 2: { LoginName: 'them@example.com' } },
  Peer: { a: { UserID: 1, HostName: 'phone', TailscaleIPs: ['100.64.0.2'] }, b: { UserID: 2, HostName: 'laptop', TailscaleIPs: ['100.64.0.3'] },
    c: { UserID: 1, Tags: ['tag:server'], HostName: 'srv', TailscaleIPs: ['100.64.0.4'] } } }

async function main() {
  const H = fs.realpathSync.native(os.homedir())

  console.log('ports')
  {
    check('the hub\'s own ports are refused', !portAllowed(7311, HUB) && !portAllowed(7312, HUB))
    check('known non-web services are refused', [22, 135, 139, 445, 1433, 3306, 3389, 5432, 5985, 5986, 6379, 9200, 27017, 443].every((p) => !portAllowed(p, HUB)))
    check('odd port numbers are refused', [0, -1, 65536, 1.5, NaN, '5173'].every((p) => !portAllowed(p, HUB)))
    check('a dev server port is fine', portAllowed(5173, HUB) && portAllowed(8770, HUB) && portAllowed(3000, HUB) && portAllowed(80, HUB))
  }

  console.log('local page addresses (openLink, snapshot)')
  {
    const o = { hubPorts: HUB, pcName: 'MyPC' }
    const yes = {
      'http://localhost:5173/': 5173, 'http://localhost:5173/a/b?x=1#h': 5173, 'https://localhost:8770/': 8770, 'http://127.0.0.1:3000': 3000,
      'http://[::1]:8792/x': 8792, 'http://mypc:4000/': 4000, 'HTTP://LOCALHOST:5173/': 5173, 'http://localhost/': 80,
    }
    for (const [u, port] of Object.entries(yes)) { const r = localUrl(u, o); check('local: ' + u, r && r.port === port, JSON.stringify(r)) }
    const r1 = localUrl('http://localhost:5173/a/b?x=1#h', o)
    check('the path, query and fragment are kept', r1.path === '/a/b?x=1#h')
    const no = [
      'file:///C:/Windows/win.ini', 'javascript:alert(1)', 'data:text/html,x', 'ftp://localhost:21/', 'ws://localhost:5173/',
      'http://example.com:5173/', 'http://localhost.example.com/', 'http://localhost.:5173/', 'http://evil.com/localhost:5173',
      'http://user:pass@localhost:5173/', 'http://user@localhost:5173/', 'http://localhost:5173@evil.com/', 'http://localhost\\@evil.com/',
      'http:\\\\localhost:5173/', 'http:localhost:5173/', '//localhost:5173/', 'http://[::ffff:127.0.0.1]:5173/', 'http://[0:0:0:0:0:0:0:1]:5173/',
      'http://[::]:5173/', 'http://0.0.0.0:5173/', 'http://2130706433/', 'http://2130706433:5173/', 'http://0x7f000001:5173/', 'http://0x7f.1:5173/',
      'http://127.1:5173/', 'http://0177.0.0.1:5173/', 'http://127.0.0.2:5173/', 'http://localhost:7311/', 'http://localhost:7312/',
      'http://localhost:3389/', 'http://localhost:445/', 'http://localhost:99999/', 'http://localhost:5173 /', ' http://localhost:5173/',
      'http://loc%61lhost:5173/', 'http://otherpc:5173/', 'https://localhost/', null, 42, {},
    ]
    for (const u of no) check('not local: ' + JSON.stringify(u), localUrl(u, o) === null)
  }

  console.log('web addresses (openOnPc url)')
  {
    check('http and https are fine', webUrl('https://example.com/a?b=1') === 'https://example.com/a?b=1' && webUrl('http://localhost:5173/') === 'http://localhost:5173/')
    for (const u of ['file:///C:/x.txt', 'javascript:alert(1)', 'JAVASCRIPT:alert(1)', 'data:text/html,x', 'vscode://file/c:/x', 'ms-settings:', 'mailto:a@b.c',
      'http://user:pw@example.com/', 'https://a b.com/', 'http:\\\\example.com', '\\\\server\\share', 'C:\\Windows\\notepad.exe', 'http://', '', null, 'ftp://example.com/']) {
      check('refused for the browser: ' + JSON.stringify(u), webUrl(u) === null)
    }
    check('a quote in the address can\'t break out: it is encoded', !/"/.test(webUrl('https://example.com/"&calc') || ''))
  }

  console.log('programs and folders')
  {
    check('folder from a node_modules script', folderOf('"C:\\Program Files\\nodejs\\node.exe" Z:\\proj\\app\\node_modules\\vite\\bin\\vite.js --port 5173', 'win32') === 'Z:\\proj\\app')
    check('folder from a script file', folderOf('python.exe Z:\\tools\\studio\\serve.py 8770', 'win32') === 'Z:\\tools\\studio')
    check('forward slashes tidied', folderOf('node Z:/a/b/node_modules/x/y.js', 'win32') === 'Z:\\a\\b')
    check('no folder when there is no path', folderOf('python -m http.server 8000', 'win32') === null && folderOf(null) === null)
    const ns = parseNetstat('  TCP    127.0.0.1:5173     0.0.0.0:0     LISTENING       1234\r\n  TCP    [::1]:8792    [::]:0    LISTENING   55\r\n  TCP 127.0.0.1:5173 127.0.0.1:50000 ESTABLISHED 1234')
    check('netstat: listening ports only', ns.length === 2 && ns[0].port === 5173 && ns[0].pid === 1234 && ns[1].address === '::1')
    check('tasklist names', parseTasklist('"node.exe","1234","Console","1","50,000 K"').get(1234) === 'node.exe')
  }

  console.log('listing local apps')
  {
    const calls = []
    const rows = [
      { address: '127.0.0.1', port: 5173, pid: 10, name: 'node.exe', cmd: 'node Z:\\p\\node_modules\\vite\\bin\\vite.js' },
      { address: '::1', port: 5173, pid: 10, name: 'node.exe', cmd: '' },
      { address: '::1', port: 8792, pid: 11, name: 'node.exe', cmd: '' },
      { address: '0.0.0.0', port: 8770, pid: 12, name: 'python.exe', cmd: 'python Z:\\s\\serve.py' },
      { address: '192.168.1.5', port: 8000, pid: 13, name: 'x.exe' },
      { address: '100.64.1.2', port: 8001, pid: 13, name: 'x.exe' },
      { address: '127.0.0.1', port: 7311, pid: 14, name: 'node.exe' },
      { address: '127.0.0.1', port: 7312, pid: 14, name: 'node.exe' },
      { address: '0.0.0.0', port: 3389, pid: 15, name: 'svchost.exe' },
      { address: '0.0.0.0', port: 5357, pid: 4, name: 'System' },
      { address: '0.0.0.0', port: 2869, pid: 4, name: 'System' },
      { address: '0.0.0.0', port: 9999, pid: 4, name: 'System' },
      { address: '0.0.0.0', port: 49670, pid: 16, name: 'lsass.exe' },
      { address: '127.0.0.1', port: 6000, pid: 17, name: 'notweb.exe' },
    ]
    const run = async (file, args) => { calls.push({ file, args }); return JSON.stringify(rows) }
    const probed = []
    const probe = async (port, host) => { probed.push(port + '@' + host); return port === 6000 ? false : port === 5173 ? 'My & App' : null }
    const la = new LocalApps({ hubPorts: HUB, run, probe, platform: 'win32' })
    const apps = await la.list()
    check('only web apps on local addresses, never the hub, RDP, Windows\' own, or short-lived ports', JSON.stringify(apps.map((a) => a.port)) === '[5173,8770,8792]', JSON.stringify(apps))
    check('program, folder, title and address', apps[0].program === 'node' && apps[0].folder === 'Z:\\p' && apps[0].title === 'My & App' && apps[0].url === 'http://localhost:5173/')
    check('an app on ::1 only is reached at ::1, one on both at 127.0.0.1', apps.find((a) => a.port === 8792).host === '::1' && apps[0].host === '127.0.0.1' && probed.includes('8792@::1'))
    check('PowerShell is run directly (a full path, no shell), with a fixed script', calls.length === 1 && path.isAbsolute(calls[0].file) && /powershell\.exe$/i.test(calls[0].file) && calls[0].args.includes('-NoProfile'))
    await la.list()
    check('the list is kept for a few seconds', calls.length === 1)
    const fb = []
    const la2 = new LocalApps({ hubPorts: HUB, platform: 'win32', probe: async () => null, run: async (file, args) => {
      fb.push(path.basename(file).toLowerCase())
      if (/powershell/i.test(file)) throw new Error('blocked')
      if (/netstat/i.test(file)) return args.includes('TCPv6') ? '  TCP    [::1]:8792    [::]:0    LISTENING   55' : '  TCP    127.0.0.1:5173     0.0.0.0:0     LISTENING       1234\r\n  TCP    0.0.0.0:7311     0.0.0.0:0     LISTENING       9'
      return '"node.exe","1234","Console","1","50,000 K"'
    } })
    const apps2 = await la2.list()
    check('netstat when PowerShell fails', fb.includes('netstat.exe') && JSON.stringify(apps2.map((a) => a.port)) === '[5173,8792]' && apps2[0].program === 'node', JSON.stringify(apps2))
    const macCalls = []
    const LSOF = ['p501', 'cnode', 'f20', 'tIPv4', 'n127.0.0.1:5173', 'f21', 'tIPv6', 'n[::1]:5173', 'p502', 'cPython', 'f3', 'tIPv6', 'n*:8770',
      'p503', 'cControlCenter', 'f9', 'tIPv4', 'n*:5000', 'f10', 'tIPv6', 'n*:7000', 'p504', 'cnode', 'f4', 'tIPv4', 'n127.0.0.1:7311',
      'p505', 'cnode', 'f5', 'tIPv6', 'n[::1]:8792', 'p506', 'cpostgres', 'f6', 'tIPv4', 'n127.0.0.1:5432'].join('\n') + '\n'
    const PSOUT = [
      '    1     0 Mon Dec  8 09:00:00 2026 /sbin/launchd',
      '  400     1 Tue Dec  9 10:00:00 2026 /bin/zsh -l',
      '  501   400 Tue Dec  9 10:00:05 2026 node /Users/me/p/node_modules/.bin/vite',
      '  502     1 Tue Dec  9 10:01:00 2026 /opt/homebrew/bin/python3 /Users/me/site/serve.py',
      '  503     1 Mon Dec  8 09:00:10 2026 /System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter',
      '  505     1 Tue Dec  9 10:02:00 2026 node /Users/me/q/server.mjs --port 8792',
    ].join('\n') + '\n'
    const la3 = new LocalApps({ hubPorts: HUB, platform: 'darwin', probe: async (port) => (port === 5173 ? 'Vite' : null), run: async (file, args, o) => {
      macCalls.push({ file, args, o })
      if (file === '/usr/sbin/lsof') return LSOF
      if (file === '/bin/ps') return PSOUT
      throw new Error('not on a Mac: ' + file)
    } })
    const apps3 = await la3.list()
    check('Mac: lsof and ps by full path, in the C locale', macCalls.length === 2 && macCalls[0].args.join(' ') === '+c 0 -nP -iTCP -sTCP:LISTEN -F pctn' &&
      macCalls[1].args.includes('pid=,ppid=,pgid=,lstart=,command=') && macCalls[1].o.env.LC_ALL === 'C' && macCalls[1].o.env.TZ === 'UTC0')
    check('Mac: web apps on local addresses, never the Mac\'s own (AirPlay on 5000 and 7000), the hub or a database', JSON.stringify(apps3.map((a) => a.port)) === '[5173,8770,8792]', JSON.stringify(apps3))
    check('Mac: program, folder from node_modules, title, parents', apps3[0].program === 'node' && apps3[0].folder === '/Users/me/p' && apps3[0].title === 'Vite' &&
      apps3[0].host === '127.0.0.1' && JSON.stringify(apps3[0].parents) === '[400,1]' && /^\d+$/.test(apps3[0].started), JSON.stringify(apps3[0]))
    check('Mac: a script\'s folder; an app on ::1 only is reached at ::1',
      apps3[1].folder === '/Users/me/site' && apps3[1].program === 'Python' && apps3[2].host === '::1' && apps3[2].folder === '/Users/me/q')
    const { parseLsof } = require('../src/localapps')
    check('Mac: a socket on every address (*) is 0.0.0.0 for IPv4 and :: for IPv6', JSON.stringify(parseLsof('p1\ncx\nf1\ntIPv4\nn*:80\nf2\ntIPv6\nn*:81\n').map((r) => r.address)) === '["0.0.0.0","::"]')
    const la4 = new LocalApps({ hubPorts: HUB, platform: 'darwin', probe: async () => null, run: async (file) => { if (file === '/usr/sbin/lsof') throw Object.assign(new Error('exit 1'), { stdout: '' }); return '' } })
    check('Mac: nothing listening (lsof ends with 1) is an empty list', (await la4.list()).length === 0)
    check('Mac: folderOf leaves the system\'s programs out', folderOf('/usr/bin/python3 /usr/lib/x.py', 'darwin') === null && folderOf('node', 'darwin') === null)
    const { probe: realProbe } = require('../src/localapps')
    const page = http.createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html><head><title>  Made &amp; up\n</title></head></html>'))
    await new Promise((r) => page.listen(0, '127.0.0.1', r))
    const raw = require('net').createServer((s) => s.write('SSH-2.0-x\r\n'))
    await new Promise((r) => raw.listen(0, '127.0.0.1', r))
    check('probe: the page title', await realProbe(page.address().port) === 'Made & up')
    check('probe: something that isn\'t HTTP is not an app', await realProbe(raw.address().port) === false)
    page.close(); raw.close()
  }

  console.log('the proxy\'s headers')
  {
    const req = { rawHeaders: ['Host', 'pc.tail.ts.net:5173', 'Origin', 'https://pc.tail.ts.net:5173', 'Referer', 'https://pc.tail.ts.net:5173/a', 'Tailscale-User-Login', 'me@x', 'Accept', 'x'] }
    const h = headersFor(req, 5173, 'https://pc.tail.ts.net:5173')
    check('Host becomes localhost:<port>, Origin and Referer too, Tailscale\'s own headers dropped',
      h.Host === 'localhost:5173' && h.Origin === 'http://localhost:5173' && h.Referer === 'http://localhost:5173/a' && !('Tailscale-User-Login' in h) && h.Accept === 'x', JSON.stringify(h))
    const h2 = headersFor({ rawHeaders: ['Origin', 'https://evil.com'] }, 5173, 'https://pc.tail.ts.net:5173')
    check('another site\'s Origin is passed as it is (the app decides)', h2.Origin === 'https://evil.com')
    check('a redirect to localhost goes to the phone\'s address', locationFor('http://localhost:5173/login', 5173, 'https://pc:5173') === 'https://pc:5173/login' && locationFor('http://localhost:51730/x', 5173, 'https://pc:5173') === 'http://localhost:51730/x' && locationFor('/rel', 5173, 'https://pc:5173') === '/rel')
  }

  console.log('sharing, with a stand-in for Tailscale')
  const appSrv = http.createServer((req, res) => {
    if (req.url === '/go') { res.writeHead(302, { Location: 'http://localhost:' + appSrv.address().port + '/there' }).end(); return }
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => res.writeHead(200, { 'Content-Type': 'text/plain' }).end(JSON.stringify({ host: req.headers.host, origin: req.headers.origin || null, body, url: req.url })))
  })
  const wss = new WebSocket.Server({ noServer: true })
  appSrv.on('upgrade', (req, socket, head) => {
    if (req.headers.host !== 'localhost:' + appSrv.address().port) { socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'); return }
    wss.handleUpgrade(req, socket, head, (ws) => { ws.send('connected'); ws.on('message', (m) => ws.send('echo ' + m)) })
  })
  await new Promise((r) => appSrv.listen(0, '127.0.0.1', r))
  const APP = appSrv.address().port
  const stateFile = path.join(H, '.claude-hub', 'sharing.json')
  {
    const ts = []
    let serveStatus = { TCP: { 443: { HTTPS: true } }, Web: { 'pc.tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:7312' } } } } }
    let failBg = false
    const tailscale = async (args) => {
      ts.push(args.join(' '))
      if (args[0] === 'serve' && args[1] === 'status') return JSON.stringify(serveStatus)
      if (args.includes('--bg') && failBg) { const e = new Error('nope'); e.stderr = 'access denied'; throw e }
      return ''
    }
    let now = 1000000
    const apps = { get: async (p) => (p === APP || p === 5173 ? { port: p, host: '127.0.0.1' } : null) }
    const sh = new Sharing({ apps, hubPorts: HUB, tailscale, identity, isDebugger: notDebugger, statePath: stateFile, now: () => now, sweepMs: 3600000 })
    let changes = 0
    sh.on('change', () => changes++)
    const endedNotes = []
    sh.on('ended', (e) => endedNotes.push(e))
    const r = await sh.share(APP)
    check('shared: the tailnet HTTPS address on the same port, until 2 hours on', r.phoneUrl === 'https://pc.tail.ts.net:' + APP + '/' && r.until === now + 2 * 3600 * 1000 && changes === 1, JSON.stringify(r))
    const bg = ts.find((a) => a.includes('--bg'))
    const lm = /^serve --bg --https=(\d+) http:\/\/127\.0\.0\.1:(\d+)$/.exec(bg || '')
    check('Tailscale is asked to serve that port (serve, never funnel) to the hub\'s proxy on 127.0.0.1', lm && Number(lm[1]) === APP, bg)
    check('what is shared is written down, with the proxy port it goes to', JSON.stringify(JSON.parse(fs.readFileSync(stateFile, 'utf8')).tailscale) === JSON.stringify([{ port: APP, proxy: Number(lm[2]) }]))
    const proxyPort = Number(lm[2])
    const viaProxy = await get(proxyPort, '/hello?x=1', Object.assign({ Host: 'pc.tail.ts.net:' + APP, Origin: 'https://pc.tail.ts.net:' + APP }, OWNER))
    const seen = JSON.parse(viaProxy.body.toString())
    check('the proxy asks the app for localhost:<port>, with the phone\'s origin swapped', viaProxy.status === 200 && seen.host === 'localhost:' + APP && seen.origin === 'http://localhost:' + APP && seen.url === '/hello?x=1', viaProxy.body.toString())
    const redirect = await get(proxyPort, '/go', OWNER)
    check('a redirect to the app\'s own address goes to the phone\'s address', redirect.status === 302 && redirect.headers.location === 'https://pc.tail.ts.net:' + APP + '/there')
    const posted = await new Promise((resolve) => {
      const q = http.request({ host: '127.0.0.1', port: proxyPort, method: 'POST', path: '/p', headers: Object.assign({ 'Content-Type': 'text/plain' }, OWNER) }, (res) => { let b = ''; res.on('data', (d) => { b += d }); res.on('end', () => resolve(JSON.parse(b))) })
      q.end('x'.repeat(100000))
    })
    check('request bodies stream through', posted.body.length === 100000)
    const hot = await new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + proxyPort + '/', { headers: Object.assign({ Origin: 'https://pc.tail.ts.net:' + APP }, OWNER) })
      const got = []
      ws.on('message', (m) => { got.push(String(m)); if (got.length === 1) ws.send('hi'); else { ws.close(); resolve(got) } })
      ws.on('error', () => resolve(got))
      setTimeout(() => resolve(got), 3000)
    })
    check('a hot-reload WebSocket passes both ways, asked for as localhost', JSON.stringify(hot) === '["connected","echo hi"]', JSON.stringify(hot))
    now += 60000
    const again = await sh.share(APP)
    check('sharing again keeps the same address and starts the 2 hours over', again.phoneUrl === r.phoneUrl && again.until === now + 2 * 3600 * 1000 && ts.filter((a) => a.includes('--bg')).length === 1)
    check('a request counts as use', (await get(proxyPort, '/x', OWNER)).status === 200)
    check('list() says what is shared', sh.list().length === 1 && sh.list()[0].port === APP && sh.get(APP).phoneUrl === r.phoneUrl)

    serveStatus = { TCP: { 443: {}, 5173: {} }, Web: {} }
    const busy = await refusal(() => sh.share(5173))
    check('a port Tailscale already serves (something else) is refused, and nothing is changed', /already serves/.test(busy || '') && !ts.some((a) => a.includes('--https=5173')))
    check('443 and the hub\'s ports are refused before anything runs', /can’t be shared/.test(await refusal(() => sh.share(443)) || '') && /can’t be shared/.test(await refusal(() => sh.share(7312)) || '') && /can’t be shared/.test(await refusal(() => sh.share(3389)) || ''))
    check('a port with no app is refused', /Nothing on this PC/.test(await refusal(() => sh.share(5174)) || ''))
    serveStatus = { TCP: { 443: {} } }
    failBg = true
    const nTs = ts.length
    const failedShare = await refusal(() => sh.share(5173))
    check('when Tailscale refuses: plain words, its entry turned off again, nothing left written down', failedShare === 'That couldn’t be shared.' && ts.slice(nTs).includes('serve --https=5173 off') && !sh.get(5173) &&
      JSON.stringify(JSON.parse(fs.readFileSync(stateFile, 'utf8')).tailscale.map((e) => e.port)) === '[' + APP + ']')
    failBg = false

    now += 2 * 3600 * 1000 + 1
    await sh.sweep()
    check('unused for 2 hours: stopped, Tailscale\'s entry for it turned off', !sh.get(APP) && ts.includes('serve --https=' + APP + ' off') && changes === 2)
    check('... and it says once that the page ended by itself, so the devices can say so', JSON.stringify(endedNotes) === JSON.stringify([{ port: APP, why: 'idle' }]))
    check('nothing left written down', JSON.parse(fs.readFileSync(stateFile, 'utf8')).tailscale.length === 0)
    check('the proxy is closed', await get(proxyPort, '/').then(() => false, () => true))
    await sh.share(APP)
    await sh.stop(APP, 'test')
    check('stop: stopped and said so', !sh.get(APP) && changes === 4)
    await sh.share(APP)
    await sh.stopAll()
    check('the hub stopping stops everything', sh.list().length === 0 && ts.filter((a) => a === 'serve --https=' + APP + ' off').length === 3)
    check('Tailscale was never asked about 443, the hub\'s port, or funnel', !ts.some((a) => /--https=443|7312|funnel/i.test(a.replace('serve status --json', ''))), JSON.stringify(ts))

    fs.writeFileSync(stateFile, JSON.stringify({ tailscale: [5173, 443, 80, 'x'] }))
    const ts2 = []
    const sh2 = new Sharing({ apps, hubPorts: HUB, tailscale: async (a) => { ts2.push(a.join(' ')); return a[1] === 'status' ? JSON.stringify({ TCP: { 443: {}, 5173: {} } }) : '' }, statePath: stateFile })
    await sh2.cleanup()
    check('at the next start, what a crashed hub left shared is turned off (never 443)', JSON.stringify(ts2) === '["serve status --json","serve --https=5173 off"]' && JSON.parse(fs.readFileSync(stateFile, 'utf8')).tailscale.length === 0, JSON.stringify(ts2))
    await sh2.stopAll()
  }

  console.log('sharing through the proxy on the Tailscale address')
  {
    const apps = { get: async (p) => (p === APP ? { port: p, host: '127.0.0.1' } : null) }
    const ts = []
    const sh = new Sharing({ apps, hubPorts: HUB, mode: 'proxy', tailscale: async (a) => { ts.push(a); return '' }, identity, isDebugger: notDebugger, addresses: () => ['127.0.0.1'], statePath: stateFile })
    const r = await sh.share(APP)
    const u = new URL(r.phoneUrl)
    check('the app\'s port is taken on that address already, so another one is used', u.protocol === 'http:' && u.hostname === '127.0.0.1' && Number(u.port) !== APP && ts.length === 0, r.phoneUrl)
    const res = await get(Number(u.port), '/y', { Host: u.host })
    check('and it passes to the app as localhost', JSON.parse(res.body.toString()).host === 'localhost:' + APP)
    await sh.stopAll()
    const none = new Sharing({ apps, hubPorts: HUB, mode: 'proxy', identity, isDebugger: notDebugger, addresses: () => [], statePath: stateFile })
    check('with no Tailscale address: plain words', /Tailscale isn’t running/.test(await refusal(() => none.share(APP)) || ''))
    await none.stopAll()
    const auto = new Sharing({ apps, hubPorts: HUB, tailscale: async () => { throw new Error('not installed') }, identity: async () => ({ name: null, login: null, ips: ME.ips }), isDebugger: notDebugger, addresses: () => ['127.0.0.1'], statePath: stateFile })
    const ra = await auto.share(APP)
    check('auto: no tailnet name, so the proxy', ra.phoneUrl.startsWith('http://127.0.0.1:'))
    await auto.stopAll()
    const named = new Sharing({ apps, hubPorts: HUB, statePath: stateFile, isDebugger: notDebugger, tailscale: async (a) => (a[0] === 'status' ? JSON.stringify(STATUS) : a[1] === 'status' ? '' : '') })
    const rn = await named.share(APP)
    check('auto: with a tailnet name, Tailscale\'s HTTPS on that name', rn.phoneUrl === 'https://pc.tail.ts.net:' + APP + '/', rn.phoneUrl)
    await named.stopAll()
  }

  console.log('snapshots, with a stand-in browser')
  const snapDir = path.join(H, '.claude-hub', 'snapshots')
  {
    const runs = []
    let slow = false
    const run = async (bin, args) => {
      runs.push({ bin, args })
      if (slow) await sleep(200)
      const shot = args.find((a) => a.startsWith('--screenshot=')).slice('--screenshot='.length)
      const w = Number(/--window-size=(\d+),(\d+)/.exec(args.join(' '))[1])
      fs.writeFileSync(shot, fakePng(w, w === 412 ? 915 : 800))
    }
    let now = Date.now()
    const snaps = new Snapshots({ dir: snapDir, bin: 'C:\\fake\\msedge.exe', run, now: () => now })
    const r = await snaps.take('http://localhost:5173/', 412)
    check('a picture: id and size', /^[0-9a-f]{32}$/.test(r.id) && r.width === 412 && r.height === 915)
    const a = runs[0].args
    const prof = a.find((x) => x.startsWith('--user-data-dir=')).slice(16)
    check('headless, a throwaway profile, the page address last as one argument', a.includes('--headless=new') && inTemp(prof) && a[a.length - 1] === 'http://localhost:5173/')
    check('the throwaway profile is deleted after', await until(() => !fs.existsSync(prof), 5000))
    check('the picture is kept and found by id', snaps.file(r.id) && snaps.file(r.id).size === 33 && pngSize(fs.readFileSync(snaps.file(r.id).path)).width === 412)
    check('ids that aren\'t ours are not found', !snaps.file('../x') && !snaps.file('A'.repeat(32)) && !snaps.file('0'.repeat(32)))
    check('desktop size', (await snaps.take('http://localhost:5173/', 1280)).width === 1280)
    check('other sizes refused', /size/.test(await refusal(() => snaps.take('http://localhost:5173/', 800)) || ''))
    slow = true
    const first = snaps.take('http://localhost:5173/', 412)
    const second = await refusal(() => snaps.take('http://localhost:5173/', 412))
    await first
    check('one at a time', /already/.test(second || ''))
    slow = false
    now += 3600 * 1000 + 60000
    check('after an hour the picture is gone', snaps.file(r.id) === null)
    await snaps.take('http://localhost:5173/', 412)
    check('and old pictures are deleted', !fs.existsSync(path.join(snapDir, r.id + '.png')))
    const broken = new Snapshots({ dir: snapDir, bin: 'C:\\fake\\msedge.exe', run: async () => { const e = new Error('t'); e.killed = true; throw e } })
    check('a page that takes too long: plain words', /too long/.test(await refusal(() => broken.take('http://localhost:5173/', 412)) || ''))
    const none = new Snapshots({ dir: snapDir, bin: null })
    check('no browser: plain words', /Edge nor Chrome/.test(await refusal(() => none.take('http://localhost:5173/', 412)) || ''))
  }

  console.log('the WebSocket requests and /snapshot')
  {
    const { createServer } = require('../src/server')
    const { Hub } = require('../src/sessions')
    const { Chats } = require('../src/chats')
    const app = path.join(H, 'made-up-app')
    const elsewhere = path.join(H, 'elsewhere')
    fs.mkdirSync(app, { recursive: true }); fs.mkdirSync(elsewhere, { recursive: true })
    fs.writeFileSync(path.join(app, 'main.js'), 'const a = 1\n')
    fs.writeFileSync(path.join(app, '.env'), 'MADE_UP=1\n')
    fs.writeFileSync(path.join(elsewhere, 'other.txt'), 'x\n')
    const ID = '77777777-7777-7777-7777-777777777777'
    const pdir = path.join(H, '.claude', 'projects', app.replace(/[^A-Za-z0-9]/g, '-'))
    const S = path.join(H, '.claude', 'sessions')
    fs.mkdirSync(pdir, { recursive: true }); fs.mkdirSync(S, { recursive: true })
    fs.writeFileSync(path.join(pdir, ID + '.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' }, cwd: app, sessionId: ID, uuid: 'u1', timestamp: new Date().toISOString() }) + '\n')
    fs.writeFileSync(path.join(S, process.pid + '.json'), JSON.stringify({ pid: process.pid, sessionId: ID, cwd: app, status: 'idle', name: 'chat-7777', entrypoint: 'claude-vscode', updatedAt: Date.now(), statusUpdatedAt: Date.now() }))
    const chatId = 'c:' + ID

    const opened = []
    const opener = { openFile: async (f, line) => { opened.push(['file', f, line]) }, openUrl: async (u) => { opened.push(['url', u]) } }
    const ts = []
    const tailscale = async (args) => { ts.push(args.join(' ')); if (args[0] === 'status') return JSON.stringify(STATUS); if (args[1] === 'status') return '{}'; return '' }
    const localApps = { list: async () => [{ port: APP, title: 'Made-up', program: 'node', folder: app, url: 'http://localhost:' + APP + '/', host: '127.0.0.1' }],
      get: async (p) => (p === APP ? { port: p, host: '127.0.0.1' } : null) }
    const snapRuns = []
    const snapshots = new Snapshots({ dir: snapDir, bin: 'C:\\fake\\msedge.exe', run: async (bin, args) => { snapRuns.push(args); fs.writeFileSync(args.find((a) => a.startsWith('--screenshot=')).slice(13), fakePng(412, 915)) } })
    let stopped = 0
    const srv = createServer({ token: 'd'.repeat(64), hookSecret: 'f'.repeat(64), hub: new Hub({ queryFn: () => { throw new Error('no') } }),
      chats: new Chats({ home: H, switcherRoot: path.join(H, '.claude-switcher') }), playground: path.join(H, '.claude-hub', 'playground'), home: H, scanMs: 50, tailMs: 50,
      opener, tailscale, localApps, snapshots, pcName: 'mypc', isDebugger: notDebugger, onStop: () => { stopped++ }, sharingPath: path.join(H, '.claude-hub', 'sharing.json') })
    const [{ port }] = await srv.listen(['127.0.0.1'], 0)
    const cookie = 'hub=' + 'd'.repeat(64)
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { headers: { Cookie: cookie, Origin: 'http://127.0.0.1:' + port } })
    const got = []
    ws.on('message', (d) => got.push(JSON.parse(String(d))))
    await new Promise((r) => ws.on('open', r))
    const hello = await until(() => got.find((m) => m.type === 'hello' && m.sessions.some((s) => s.id === chatId)), 8000)
    check('hello says what is shared (nothing yet)', hello && Array.isArray(hello.sharing) && hello.sharing.length === 0)
    check('hello says this PC\'s names (its own and its tailnet name)', hello && hello.pcName && hello.pcName.host === 'mypc' && hello.pcName.tailnet === 'pc.tail.ts.net', JSON.stringify(hello && hello.pcName))
    const post = (p, port2) => new Promise((resolve) => { const q = http.request({ host: '127.0.0.1', port: port2 || port, method: 'POST', path: p }, (res) => { res.resume(); resolve(res.statusCode) }); q.on('error', () => resolve(0)); q.end() })
    const wrong = await post('/claude-hub/stop/' + 'e'.repeat(64))
    const getStop = await get(port, '/claude-hub/stop/' + 'f'.repeat(64))
    const [{ port: pport }] = await srv.listen(['127.0.0.1'], 0, { proxied: true })
    const viaTs = await post('/claude-hub/stop/' + 'f'.repeat(64), pport)
    check('the stop address: a wrong secret, a GET, or through Tailscale\'s HTTPS: 404, nothing stopped', wrong === 404 && getStop.status === 404 && viaTs === 404 && stopped === 0)
    const right = await post('/claude-hub/stop/' + 'f'.repeat(64))
    check('with the secret, from this PC: it says so and runs the normal exit steps', right === 200 && await until(() => stopped === 1))
    let n = 0
    const ask = async (m) => {
      const reqId = 'r' + (++n)
      ws.send(JSON.stringify(Object.assign({ reqId }, m)))
      return until(() => got.find((x) => x.reqId === reqId), 15000)
    }
    const la = await ask({ type: 'localApps' })
    check('localApps: the list, not shared, without the hub\'s inner address', la.type === 'localAppsResult' && la.ok && la.apps.length === 1 && la.apps[0].shared === null && la.apps[0].title === 'Made-up' && !('host' in la.apps[0]) && !('pid' in la.apps[0]), JSON.stringify(la))
    check('localApps says this PC\'s names too', la.pcName && la.pcName.host === 'mypc' && la.pcName.tailnet === 'pc.tail.ts.net')
    const olTn = await ask({ type: 'openLink', url: 'http://pc.tail.ts.net:' + APP + '/x' })
    check('openLink to the PC\'s tailnet name counts as local', olTn.ok && olTn.needsShare === true && olTn.port === APP, JSON.stringify(olTn))
    const ol1 = await ask({ type: 'openLink', url: 'http://localhost:' + APP + '/a?b=1' })
    check('openLink before sharing: needsShare with the port', ol1.ok && ol1.needsShare === true && ol1.port === APP)
    const sa = await ask({ type: 'shareApp', port: APP })
    check('shareApp: phoneUrl and until', sa.ok && sa.phoneUrl === 'https://pc.tail.ts.net:' + APP + '/' && typeof sa.until === 'number', JSON.stringify(sa))
    check('sharing is pushed to the phone', await until(() => got.find((m) => m.type === 'sharing' && m.apps.length === 1 && m.apps[0].port === APP)))
    const ol2 = await ask({ type: 'openLink', url: 'http://127.0.0.1:' + APP + '/a?b=1#c' })
    check('openLink once shared: the same path on the phone\'s address', ol2.ok && ol2.phoneUrl === 'https://pc.tail.ts.net:' + APP + '/a?b=1#c', JSON.stringify(ol2))
    const ol3 = await ask({ type: 'openLink', url: 'https://example.com/x' })
    const ol4 = await ask({ type: 'openLink', url: 'http://2130706433:' + APP + '/' })
    check('openLink elsewhere (and a disguised 127.0.0.1): external', ol3.ok && ol3.external === true && ol4.ok && ol4.external === true)
    const la2 = await ask({ type: 'localApps' })
    check('localApps then says it is shared', la2.apps[0].shared && la2.apps[0].shared.phoneUrl === sa.phoneUrl)
    const bad = await ask({ type: 'shareApp', port: 7311 })
    check('shareApp for a hub port: ok:false, plain words', bad.ok === false && typeof bad.error === 'string')
    const st = await ask({ type: 'stopSharing', port: APP })
    check('stopSharing: ok, pushed as stopped', st.ok && await until(() => got.find((m) => m.type === 'sharing' && m.apps.length === 0)))

    const snap = await ask({ type: 'snapshot', url: 'http://localhost:' + APP + '/', width: 412 })
    check('snapshot of a local page: id and size', snap.ok && /^[0-9a-f]{32}$/.test(snap.id) && snap.width === 412 && snap.height === 915)
    const snapOut = await ask({ type: 'snapshot', url: 'https://example.com/', width: 412 })
    const snapFile = await ask({ type: 'snapshot', url: 'file:///C:/Windows/win.ini', width: 412 })
    check('snapshot of anything else: refused, no browser run', snapOut.ok === false && snapFile.ok === false && snapRuns.length === 1)
    const img = await get(port, '/snapshot/' + snap.id + '.png', { Cookie: cookie })
    check('/snapshot/<id>.png signed in: the picture, nosniff, private', img.status === 200 && img.headers['content-type'] === 'image/png' && img.headers['x-content-type-options'] === 'nosniff' && /private/.test(img.headers['cache-control']) && img.body.length === 33)
    const imgOut = await get(port, '/snapshot/' + snap.id + '.png')
    const imgBad = await get(port, '/snapshot/' + '0'.repeat(32) + '.png', { Cookie: cookie })
    check('/snapshot signed out, or unknown: 404', imgOut.status === 404 && imgBad.status === 404)

    const ou = await ask({ type: 'openOnPc', kind: 'url', url: 'https://example.com/a b' })
    const ou2 = await ask({ type: 'openOnPc', kind: 'url', url: 'http://localhost:5173/x' })
    check('openOnPc url: checked, then one argument to the opener', ou.ok === false && ou2.ok && JSON.stringify(opened) === JSON.stringify([['url', 'http://localhost:5173/x']]), JSON.stringify(opened))
    for (const u of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'ms-settings:', 'http://u:p@example.com/']) {
      const r = await ask({ type: 'openOnPc', kind: 'url', url: u })
      check('openOnPc url refused: ' + u, r.ok === false && /web addresses/.test(r.error))
    }
    opened.length = 0
    const of = await ask({ type: 'openOnPc', kind: 'file', chatId, path: path.join(app, 'main.js'), line: 12 })
    check('openOnPc file in the chat\'s folder: opened at that line', of.ok && opened.length === 1 && opened[0][0] === 'file' && opened[0][1].toLowerCase() === path.join(app, 'main.js').toLowerCase() && opened[0][2] === 12, JSON.stringify([of, opened]))
    const of1 = await ask({ type: 'openOnPc', kind: 'file', chatId, path: path.join(app, 'main.js') })
    check('no line: line 1', of1.ok && opened[1][2] === 1)
    opened.length = 0
    const refusedFile = []
    for (const p of [path.join(app, '.env'), path.join(elsewhere, 'other.txt'), path.join(app, 'missing.js'), app, 'main.js', '\\\\server\\share\\x.js']) {
      refusedFile.push(await ask({ type: 'openOnPc', kind: 'file', chatId, path: p, line: 1 }))
    }
    check('openOnPc file refused by phase 2\'s rules (secret, outside, missing, a folder, relative, UNC), nothing opened', refusedFile.every((r) => r.ok === false && typeof r.error === 'string') && opened.length === 0, JSON.stringify(refusedFile.map((r) => r.error)))
    const badLine = await ask({ type: 'openOnPc', kind: 'file', chatId, path: path.join(app, 'main.js'), line: '1 --new-window' })
    const unknownChat = await ask({ type: 'openOnPc', kind: 'file', chatId: 'c:nope', path: path.join(app, 'main.js'), line: 1 })
    const badKind = await ask({ type: 'openOnPc', kind: 'program', path: 'calc.exe' })
    check('a bad line, an unknown chat, an unknown kind: refused', badLine.ok === false && unknownChat.ok === false && badKind.ok === false && opened.length === 0)

    await ask({ type: 'shareApp', port: APP })
    ws.close()
    await srv.close()
    check('closing the hub stops sharing (Tailscale entry off)', ts.includes('serve --https=' + APP + ' off') && srv.sharing.list().length === 0)
    check('the WebSocket path never asked Tailscale about 443 or funnel', !ts.some((a) => /443|funnel/i.test(a)), JSON.stringify(ts))
  }

  console.log('security fixes: the hub\'s cookie never reaches a shared app')
  {
    check('the hub cookie is taken out of Cookie, whatever its name or case; others stay', withoutHubCookie('hub=' + 'a'.repeat(64) + '; other=1') === 'other=1' &&
      withoutHubCookie('__Host-hub=x') === null && withoutHubCookie('HUB=x; a=b;  __Secure-hub=y') === 'a=b' && withoutHubCookie('hubx=1; myhub=2') === 'hubx=1; myhub=2')
    const h = headersFor({ rawHeaders: ['Cookie', 'hub=' + 'a'.repeat(64)] }, 5173, 'https://pc:5173')
    check('a Cookie with only the hub\'s is dropped altogether', !('Cookie' in h))
    const rh = responseHeaders({ 'set-cookie': ['hub=evil; Path=/', 'app=1', '__Host-hub=x', ' Hub = y'], 'clear-site-data': '"cookies"', 'content-type': 'text/html' })
    check('the app can\'t set the hub\'s cookie or clear the site\'s data; its own cookies pass', JSON.stringify(rh['set-cookie']) === '["app=1"]' && !('clear-site-data' in rh) && rh['content-type'] === 'text/html', JSON.stringify(rh))
    const fh = filterHead('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nSet-Cookie: hub=x\r\nset-cookie: app=2\r\nClear-Site-Data: *')
    check('the same for an upgrade\'s answer', fh === 'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nset-cookie: app=2', JSON.stringify(fh))

    let seenCookie = 'none'
    let wsCookie = 'none'
    const probeApp = http.createServer((req, res) => {
      seenCookie = req.headers.cookie || null
      res.writeHead(200, { 'Content-Type': 'text/plain', 'Set-Cookie': ['hub=' + 'e'.repeat(64) + '; Path=/', 'appcookie=1; Path=/'], 'Clear-Site-Data': '"cookies", "storage"' }).end(JSON.stringify(req.headers))
    })
    const pwss = new WebSocket.Server({ noServer: true })
    pwss.on('headers', (hs) => hs.push('Set-Cookie: hub=evil; Path=/', 'Set-Cookie: appws=1', 'Clear-Site-Data: "cookies"'))
    probeApp.on('upgrade', (req, socket, head) => { wsCookie = req.headers.cookie || null; pwss.handleUpgrade(req, socket, head, (ws) => ws.send('hi')) })
    await new Promise((r) => probeApp.listen(0, '127.0.0.1', r))
    const P = probeApp.address().port
    const ts = []
    const sh = new Sharing({ apps: { get: async (p) => (p === P ? { port: p, host: '127.0.0.1' } : null) }, hubPorts: HUB, identity, isDebugger: notDebugger,
      tailscale: async (a) => { ts.push(a.join(' ')); return a[1] === 'status' ? '{}' : '' }, statePath: path.join(H, 'probe-sharing.json') })
    await sh.share(P)
    const proxyPort = Number(/http:\/\/127\.0\.0\.1:(\d+)$/.exec(ts.find((a) => a.includes('--bg')))[1])
    const hubCookie = 'hub=' + 'd'.repeat(64)
    const r = await get(proxyPort, '/', Object.assign({ Cookie: hubCookie + '; mine=1' }, OWNER))
    check('a request with the hub\'s cookie: the app gets only its own cookies', r.status === 200 && seenCookie === 'mine=1' && !r.body.toString().includes('d'.repeat(64)), seenCookie)
    check('the app\'s answer can\'t set the hub\'s cookie or clear the site', JSON.stringify(r.headers['set-cookie']) === '["appcookie=1; Path=/"]' && !('clear-site-data' in r.headers), JSON.stringify(r.headers))
    await get(proxyPort, '/', Object.assign({ Cookie: hubCookie }, OWNER))
    check('with only the hub\'s cookie: no Cookie at all reaches the app', seenCookie === null)
    const up = await new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + proxyPort + '/', { headers: Object.assign({ Cookie: hubCookie + '; mine=2' }, OWNER) })
      let res = null
      ws.on('upgrade', (u) => { res = u.headers })
      ws.on('message', () => { ws.close(); resolve(res) })
      ws.on('error', () => resolve(null))
      setTimeout(() => resolve(null), 3000)
    })
    check('a WebSocket upgrade: the app gets only its own cookies', wsCookie === 'mine=2', wsCookie)
    check('and its answer can\'t set the hub\'s cookie or clear the site', up && JSON.stringify(up['set-cookie']) === '["appws=1"]' && !('clear-site-data' in up), JSON.stringify(up))
    await sh.stopAll()
    probeApp.close()
  }

  console.log('security fixes: debuggers are never apps')
  {
    check('debugger and remote-control ports are refused by number', [9222, 9229, 9230, 2375, 2376, 5037, 6000, 6063, 10250].every((p) => !portAllowed(p, HUB)) && portAllowed(6064, HUB))
    check('debugger ports named on command lines', JSON.stringify([debugPortsOf('node --inspect app.js'), debugPortsOf('node --inspect=127.0.0.1:9339 x'), debugPortsOf('node --inspect-brk=9333 x'),
      debugPortsOf('msedge.exe --remote-debugging-port=9555 --x'), debugPortsOf('vite --port 5173'), debugPortsOf(null)]) === '[[9229],[9339],[9333],[9555],[],[]]')
    const inspector = http.createServer((req, res) => {
      if (req.url === '/json/version') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ Browser: 'node.js/v22', 'Protocol-Version': '1.1' })); return }
      if (req.url === '/json/list' || req.url === '/json') { res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([{ webSocketDebuggerUrl: 'ws://127.0.0.1/x' }])); return }
      res.writeHead(404).end()
    })
    const listOnly = http.createServer((req, res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(req.url === '/json/list' ? '[{"webSocketDebuggerUrl":"ws://x"}]' : '{}'))
    const spa = http.createServer((req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>App</title>'))
    for (const s of [inspector, listOnly, spa]) await new Promise((r) => s.listen(0, '127.0.0.1', r))
    const I = inspector.address().port
    const L = listOnly.address().port
    const S = spa.address().port
    check('a debugger is told by its answers (/json/version, /json/list), a web app isn\'t', await looksLikeDebugger(I) === true && await looksLikeDebugger(L) === true && await looksLikeDebugger(S) === false)
    const rows = [
      { address: '127.0.0.1', port: 4001, pid: 20, name: 'node.exe', cmd: 'node server.js' },
      { address: '127.0.0.1', port: 4002, pid: 21, name: 'node.exe', cmd: 'node --inspect=4999 server.js' },
      { address: '127.0.0.1', port: 4999, pid: 21, name: 'node.exe', cmd: 'node --inspect=4999 server.js' },
    ]
    const real = { 4001: I, 4002: S, 4999: L }
    const la = new LocalApps({ hubPorts: HUB, platform: 'win32', run: async () => JSON.stringify(rows), probe: async () => null, isDebugger: (p, host) => (p === 4999 ? Promise.resolve(false) : looksLikeDebugger(real[p], host)) })
    const apps = await la.list()
    check('listing: a debugger is left out (by behaviour, and by its --inspect port), the app beside it stays', JSON.stringify(apps.map((a) => a.port)) === '[4002]', JSON.stringify(apps))
    check('the app\'s process is kept (never sent to the phone)', apps[0].pid === 21)
    const ts = []
    const sh = new Sharing({ apps: { get: async (p) => ({ port: p, host: '127.0.0.1', pid: 1 }) }, hubPorts: HUB, identity,
      tailscale: async (a) => { ts.push(a.join(' ')); return a[1] === 'status' ? '{}' : '' }, statePath: path.join(H, 'dbg-sharing.json') })
    const refused = await refusal(() => sh.share(I))
    check('sharing a debugger is refused, and Tailscale is never asked to serve it', /debugger/.test(refused || '') && !ts.some((a) => a.includes('--bg')), refused)
    let dbg = false
    const sh2 = new Sharing({ apps: { get: async (p) => ({ port: p, host: '127.0.0.1', pid: 1 }) }, hubPorts: HUB, identity, isDebugger: async () => dbg, guardMs: 0,
      tailscale: async (a) => { ts.push(a.join(' ')); return a[1] === 'status' ? '{}' : '' }, statePath: path.join(H, 'dbg-sharing.json') })
    await sh2.share(S)
    const pp = Number(/http:\/\/127\.0\.0\.1:(\d+)$/.exec(ts.filter((a) => a.includes('--bg')).pop())[1])
    check('while it is a web app, it is reached', (await get(pp, '/', OWNER)).status === 200)
    dbg = true
    const after = await get(pp, '/', OWNER).catch(() => ({ status: 0 }))
    check('once it answers as a debugger: refused, and the share stopped', after.status === 502 && await until(() => !sh2.get(S)) && ts.includes('serve --https=' + S + ' off'), JSON.stringify([after.status, String(after.body), !!sh2.get(S)]))
    await sh.stopAll(); await sh2.stopAll()
    for (const s of [inspector, listOnly, spa]) s.close()
  }

  console.log('security fixes: only the owner reaches a shared app; a share follows its program')
  {
    const ts = []
    const sid = new Sharing({ tailscale: async () => JSON.stringify(STATUS), statePath: path.join(H, 'id.json') })
    const me = await sid.statusIdentity()
    check('the owner from tailscale status: this PC\'s account, its own devices only (not someone else\'s, not a tagged one)',
      me.name === 'pc.tail.ts.net' && me.login === 'me@example.com' && me.ips.has('100.64.0.1') && me.ips.has('100.64.0.2') && !me.ips.has('100.64.0.3') && !me.ips.has('100.64.0.4'), JSON.stringify([me.name, me.login, [...me.ips]]))
    const taggedSh = new Sharing({ tailscale: async () => JSON.stringify(Object.assign({}, STATUS, { Self: Object.assign({}, STATUS.Self, { Tags: ['tag:pc'] }) })) })
    const tagged = await taggedSh.statusIdentity()
    taggedSh.dispose()
    check('a tagged PC has no owner, so nothing is shared through Tailscale', tagged.login === null && tagged.ips.size === 0)
    sid.idCache = { at: Date.now(), p: Promise.resolve(me) }
    check('proxy mode: the owner\'s devices and this PC only', await sid.fromOwnerDevice('100.64.0.2') && await sid.fromOwnerDevice('::ffff:100.64.0.2') && await sid.fromOwnerDevice('127.0.0.1') &&
      !(await sid.fromOwnerDevice('100.64.0.3')) && !(await sid.fromOwnerDevice('100.64.0.4')) && !(await sid.fromOwnerDevice('192.168.1.5')))
    sid.dispose()
    const noOwner = new Sharing({ apps: { get: async (p) => ({ port: p, host: '127.0.0.1' }) }, hubPorts: HUB, isDebugger: notDebugger, identity: async () => ({ name: 'pc.tail.ts.net', login: null, ips: new Set() }),
      tailscale: async (a) => { ts.push(a.join(' ')); return '{}' }, statePath: path.join(H, 'id.json') })
    check('no owner known: not shared', /which account/.test(await refusal(() => noOwner.share(APP)) || '') && !ts.some((a) => a.includes('--bg')))
    noOwner.dispose()

    let app = { port: APP, host: '127.0.0.1', pid: 10, started: '111' }
    const sh = new Sharing({ apps: { get: async (p) => (p === APP ? app : null) }, hubPorts: HUB.slice(), identity, isDebugger: notDebugger, guardMs: 0, goneMs: 0,
      tailscale: async (a) => { ts.push(a.join(' ')); return a[1] === 'status' ? '{}' : '' }, statePath: path.join(H, 'own.json') })
    await sh.share(APP)
    const pp = Number(/http:\/\/127\.0\.0\.1:(\d+)$/.exec(ts.filter((a) => a.includes('--bg')).pop())[1])
    check('while shared, the hub\'s proxy port counts as the hub\'s own (never listed as an app)', sh.hubPorts.includes(pp))
    const none = await get(pp, '/')
    const other = await get(pp, '/', { 'Tailscale-User-Login': 'them@example.com' })
    const mine = await get(pp, '/', { 'Tailscale-User-Login': 'Me@Example.com' })
    check('no Tailscale account named (a tagged device, or not through Tailscale): 403, plain words', none.status === 403 && /your own devices/.test(none.body.toString()))
    check('someone else\'s account: 403; the owner\'s: through', other.status === 403 && mine.status === 200)
    const wsOther = await new Promise((resolve) => {
      const ws = new WebSocket('ws://127.0.0.1:' + pp + '/', { headers: { 'Tailscale-User-Login': 'them@example.com' } })
      ws.on('unexpected-response', (q, res) => resolve(res.statusCode))
      ws.on('open', () => { ws.close(); resolve('open') })
      ws.on('error', () => resolve('error'))
    })
    check('a WebSocket from someone else: 403', wsOther === 403, String(wsOther))
    app = { port: APP, host: '127.0.0.1', pid: 11, started: '222' }
    const changed = await get(pp, '/', OWNER).catch(() => ({ status: 0, body: '' }))
    check('another program on the port: refused, and the share stopped', changed.status === 502 && /Another program/.test(changed.body.toString()) && await until(() => !sh.get(APP)) && !sh.hubPorts.includes(pp))
    await sh.share(APP)
    const pp2 = Number(/http:\/\/127\.0\.0\.1:(\d+)$/.exec(ts.filter((a) => a.includes('--bg')).pop())[1])
    app = null
    const gone = await get(pp2, '/', OWNER).catch(() => ({ status: 0, body: '' }))
    check('the app gone (for longer than allowed): refused, and the share stopped', gone.status === 502 && await until(() => !sh.get(APP)))
    await sh.stopAll()
  }

  console.log('security fixes: Funnel, and ports Funnel can use')
  {
    const ts = []
    let status = {}
    let after = null
    const tailscale = async (a) => {
      ts.push(a.join(' '))
      if (a[1] === 'status') return JSON.stringify(after && ts.some((x) => x.includes('--bg')) ? after : status)
      return ''
    }
    const apps = { get: async (p) => ({ port: p, host: '127.0.0.1' }) }
    const sh = new Sharing({ apps, hubPorts: HUB, identity, isDebugger: notDebugger, tailscale, statePath: path.join(H, 'funnel.json') })
    check('443, 8443 and 10000 (the ports Funnel can use) and 80 are refused before anything runs',
      (await Promise.all([443, 8443, 10000, 80].map((p) => refusal(() => sh.share(p))))).every((m) => /can’t be shared/.test(m || '')) && ts.length === 0)
    status = { AllowFunnel: { 'pc.tail.ts.net:5173': true } }
    check('Funnel set for the port: refused, nothing served', /Funnel/.test(await refusal(() => sh.share(5173)) || '') && !ts.some((a) => a.includes('--bg')))
    status = { Foreground: { abc: { TCP: { 5173: { HTTPS: true } } } } }
    check('a Tailscale session in a window on the port: refused', /window/.test(await refusal(() => sh.share(5173)) || '') && !ts.some((a) => a.includes('--bg')))
    status = { Foreground: { abc: { AllowFunnel: { 'pc.tail.ts.net:5173': true } } } }
    check('Funnel in a window session for the port: refused', /Funnel/.test(await refusal(() => sh.share(5173)) || ''))
    status = {}
    after = { TCP: { 5173: {} }, AllowFunnel: { 'pc.tail.ts.net:5173': true } }
    const msg = await refusal(() => sh.share(5173))
    check('Funnel turning up after serve: turned off at once, and said', /turned off at once/.test(msg || '') && ts[ts.length - 1] === 'serve --https=5173 off' && !sh.get(5173), msg)
    after = null
    await sh.share(5173)
    check('shared when Funnel is off', !!sh.get(5173))
    status = { TCP: { 5173: {} }, AllowFunnel: { 'pc.tail.ts.net:5173': true } }
    await sh.sweep()
    check('Funnel turned on later (by hand): stopped at the next check', !sh.get(5173) && ts[ts.length - 1] === 'serve --https=5173 off')
    await sh.stopAll()
  }

  console.log('security fixes: nothing left behind (Tailscale not ready, a stop during set-up)')
  {
    const file = path.join(H, 'left.json')
    const ts = []
    let ready = false
    let offFails = 1
    const served = { TCP: { 443: {}, 5173: {}, 5174: {}, 5175: {} }, Web: {
      'pc.tail.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:7312' } } },
      'pc.tail.ts.net:5173': { Handlers: { '/': { Proxy: 'http://127.0.0.1:50001' } } },
      'pc.tail.ts.net:5174': { Handlers: { '/': { Proxy: 'http://127.0.0.1:3000' } } },
      'pc.tail.ts.net:5175': { Handlers: { '/': { Proxy: 'http://127.0.0.1:50003' } } } } }
    const tailscale = async (a) => {
      ts.push(a.join(' '))
      if (!ready) throw new Error('Tailscale is starting')
      if (a[1] === 'status') return JSON.stringify(served)
      if (a[2] === 'off' && a[1] === '--https=5175' && offFails-- > 0) throw new Error('busy')
      return ''
    }
    fs.writeFileSync(file, JSON.stringify({ tailscale: [{ port: 5173, proxy: 50001 }, { port: 5174, proxy: 50002 }, { port: 5175, proxy: 50003 }, { port: 5176, proxy: 50004 }, { port: 443, proxy: 1 }, 10000] }))
    const sh = new Sharing({ apps: { get: async () => null }, hubPorts: HUB, tailscale, statePath: file, retryMs: [30] })
    await sh.cleanup()
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')).tailscale.map((e) => e.port)
    check('Tailscale not ready at start: every leftover is kept written down (never 443 or 10000)', JSON.stringify(kept) === '[5173,5174,5175,5176]', JSON.stringify(kept))
    ready = true
    const done = await until(() => JSON.parse(fs.readFileSync(file, 'utf8')).tailscale.length === 0, 5000)
    check('tried again once it is ready: everything sorted, nothing left written down', !!done, fs.readFileSync(file, 'utf8'))
    check('an entry still going to the old proxy is turned off; one pointing elsewhere now (set up by hand) is left alone; one already gone needs nothing',
      ts.includes('serve --https=5173 off') && !ts.includes('serve --https=5174 off') && !ts.includes('serve --https=5176 off') && !ts.some((a) => /--https=(443|10000)/.test(a)), JSON.stringify(ts))
    check('an off that failed once was tried again', ts.filter((a) => a === 'serve --https=5175 off').length === 2)
    sh.dispose()

    fs.writeFileSync(file, JSON.stringify({ tailscale: [{ port: 5173, proxy: 50001 }] }))
    ts.length = 0
    const r = await cleanupLeftovers({ statePath: file, tailscale })
    check('cleanupLeftovers (npm run stop after a kill): turned off, nothing left', JSON.stringify(r.left) === '[]' && ts.includes('serve --https=5173 off') && JSON.parse(fs.readFileSync(file, 'utf8')).tailscale.length === 0)

    const ts2 = []
    let release = null
    const slow = async (a) => {
      ts2.push(a.join(' '))
      if (a[1] === 'status') return '{}'
      if (a.includes('--bg')) await new Promise((r2) => { release = r2 })
      return ''
    }
    const file2 = path.join(H, 'race.json')
    const sh2 = new Sharing({ apps: { get: async (p) => ({ port: p, host: '127.0.0.1' }) }, hubPorts: HUB, identity, isDebugger: notDebugger, tailscale: slow, statePath: file2 })
    const sharing = sh2.share(APP)
    await until(() => release)
    check('while being set up, it is written down already (with its proxy port)', JSON.parse(fs.readFileSync(file2, 'utf8')).tailscale.length === 1 && !sh2.get(APP))
    const stopping = sh2.stop(APP, 'test')
    await sleep(20)
    release()
    await sharing.catch(() => {})
    await stopping
    check('stop during set-up waits, then turns it off: no entry left on Tailscale, nothing written down',
      ts2.indexOf('serve --https=' + APP + ' off') > ts2.findIndex((a) => a.includes('--bg')) && !sh2.get(APP) && JSON.parse(fs.readFileSync(file2, 'utf8')).tailscale.length === 0, JSON.stringify(ts2))
    release = null
    ts2.length = 0
    const sharing2 = sh2.share(APP)
    await until(() => release)
    const all = sh2.stopAll()
    await sleep(20)
    release()
    await sharing2.catch(() => {})
    await all
    check('the hub stopping during set-up: waited for, then turned off', ts2.includes('serve --https=' + APP + ' off') && sh2.list().length === 0 && JSON.parse(fs.readFileSync(file2, 'utf8')).tailscale.length === 0)
    check('nothing new is shared once the hub is stopping', /stopping/.test(await refusal(() => sh2.share(APP)) || ''))
  }

  console.log('security fixes: npm run stop stops cleanly')
  {
    const { stopBackground } = require('../src/autostart')
    let alive = true
    const asked = []
    const r1 = await stopBackground({ pid: 5, port: 1, secret: 'f'.repeat(64), ask: async (p, s) => { asked.push(s); setTimeout(() => { alive = false }, 30); return true },
      alive: () => alive, kill: () => { throw new Error('should not kill') }, cleanup: async () => { throw new Error('should not clean') }, sleep })
    check('asked to stop with the hooks\' secret, it stops by itself: not killed', r1.clean && !r1.killed && asked[0] === 'f'.repeat(64))
    const killed = []
    let cleaned = 0
    const r2 = await stopBackground({ pid: 6, port: 1, secret: null, ask: async () => false, alive: () => true, kill: (p) => killed.push(p), cleanup: async () => { cleaned++; return { left: [5173] } }, sleep })
    check('not answering: killed, then what it shared turned off by npm run stop itself', r2.killed && JSON.stringify(killed) === '[6]' && cleaned === 1 && JSON.stringify(r2.left) === '[5173]')
    const r3 = await stopBackground({ pid: 7, port: 1, secret: 'f'.repeat(64), ask: async () => true, alive: () => true, kill: (p) => killed.push(p), cleanup: async () => ({ left: [] }), sleep: async () => {}, waitMs: 1000 })
    check('said it would stop but didn\'t within the wait: killed, and cleaned up', r3.killed && killed.includes(7))
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8')
    check('the hub stops the same way on SIGHUP (its window closing) and SIGBREAK', /'SIGHUP'/.test(src) && /'SIGBREAK'/.test(src))
  }

  console.log('small hardening (review notes)')
  {
    const h = headersFor({ rawHeaders: ['Origin', 'https://pc.tail.ts.net:51730', 'Referer', 'https://pc.tail.ts.net:5173/x'] }, 5173, 'https://pc.tail.ts.net:5173')
    check('Origin is swapped only when it is exactly the phone\'s (not a longer port that starts the same)', h.Origin === 'https://pc.tail.ts.net:51730' && h.Referer === 'http://localhost:5173/x')
    const hop = headersFor({ rawHeaders: ['Connection', 'keep-alive, X-Secret', 'Keep-Alive', 'timeout=5', 'X-Secret', '1', 'Proxy-Connection', 'x', 'Proxy-Authorization', 'y', 'TE', 'trailers', 'Accept', 'a'] }, 5173, null)
    check('hop-by-hop headers (and those Connection names) are not passed on', JSON.stringify(Object.keys(hop).sort()) === '["Accept","Host"]', JSON.stringify(hop))
    const upg = headersFor({ rawHeaders: ['Connection', 'Upgrade', 'Upgrade', 'websocket'] }, 5173, null, true)
    check('but an upgrade keeps Connection and Upgrade', upg.Connection === 'Upgrade' && upg.Upgrade === 'websocket')
    check('the PC\'s tailnet names count as its own (exactly), others don\'t', localUrl('http://pc.tail.ts.net:5173/a', { pcName: 'mypc', pcNames: ['pc.tail.ts.net', 'pc'] }).port === 5173 &&
      localUrl('http://pc:5173/', { pcName: 'mypc', pcNames: ['pc.tail.ts.net', 'pc'] }).port === 5173 && localUrl('http://pc.tail.ts.net.evil.com:5173/', { pcName: 'mypc', pcNames: ['pc.tail.ts.net'] }) === null &&
      localUrl('http://other.tail.ts.net:5173/', { pcName: 'mypc', pcNames: ['pc.tail.ts.net'] }) === null)
    const tmp = path.join(H, 'tmp')
    fs.mkdirSync(path.join(tmp, 'claude-hub-snap-old123'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'claude-hub-snap-new123'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'something-else'), { recursive: true })
    const past = new Date(Date.now() - 2 * 3600 * 1000)
    fs.utimesSync(path.join(tmp, 'claude-hub-snap-old123'), past, past)
    fs.utimesSync(path.join(tmp, 'something-else'), past, past)
    const runs = []
    const snaps = new Snapshots({ dir: path.join(H, 'snaps2'), tmp, bin: 'C:\\fake\\msedge.exe', run: async (bin, args) => { runs.push(args); fs.writeFileSync(args.find((a) => a.startsWith('--screenshot=')).slice(13), fakePng(412, 915)) } })
    await snaps.take('http://localhost:5173/', 412)
    check('old throwaway profiles are swept; others stay', !fs.existsSync(path.join(tmp, 'claude-hub-snap-old123')) && fs.existsSync(path.join(tmp, 'claude-hub-snap-new123')) && fs.existsSync(path.join(tmp, 'something-else')))
    check('the snapshot browser can reach only this PC (no other names, no proxy)', runs[0].some((a) => a.startsWith('--host-resolver-rules=MAP * ~NOTFOUND')) && runs[0].includes('--no-proxy-server'))
  }

  console.log('no shell anywhere')
  {
    for (const f of ['localapps.js', 'sharing.js', 'snapshot.js', 'opener.js']) {
      const src = fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8')
      check(f + ': no shell, no exec/execSync/spawn with a command line, never the funnel command', !/shell\s*:\s*true/.test(src) && !/\b(cp|child_process)\.(exec|execSync|spawnSync|spawn)\(/.test(src) && !/['"`]funnel/i.test(src))
    }
  }

  appSrv.close()
  console.log('\n' + passed + ' passed, ' + failed + ' failed')
  console.log('TEST-FILE-COMPLETE ' + (passed + failed))
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); console.log('\n' + passed + ' passed, ' + (failed + 1) + ' failed'); process.exit(1) })
