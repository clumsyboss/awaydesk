const crypto = require('crypto')
const http = require('http')
const net = require('net')

function helloProof(secret, nonce) {
  return crypto.createHmac('sha256', String(secret)).update('awaydesk-hello\n' + nonce).digest('hex')
}

function provenRequest(port, secret, method, url, o) {
  o = o || {}
  return new Promise((resolve) => {
    let made = 0
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    agent.createConnection = (opts, cb) => {
      if (made++) { cb(new Error('not the connection that proved itself')); return undefined }
      return net.connect({ host: '127.0.0.1', port })
    }
    const ask = (method, path, body, then) => {
      const headers = body ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } : {}
      const req = http.request({ agent, host: '127.0.0.1', port, method, path, headers, timeout: o.timeoutMs || 5000 }, (res) => {
        let text = ''
        res.setEncoding('utf8')
        res.on('data', (d) => { text += d })
        res.on('end', () => then({ code: res.statusCode, body: text }))
      })
      req.on('timeout', () => req.destroy())
      req.on('error', () => then({ code: 0, body: '' }))
      req.end(body)
    }
    const done = (r) => { agent.destroy(); resolve(r) }
    if (!/^[a-f0-9]{64}$/.test(String(secret || ''))) { done({ code: -1, body: '' }); return }
    const nonce = crypto.randomBytes(32).toString('hex')
    ask('GET', '/claude-hub/hello/' + nonce, null, (h) => {
      if (h.code === 0) { done(h); return }
      const want = Buffer.from(helloProof(secret, nonce))
      const got = Buffer.from(String(h.body).trim())
      if (h.code !== 200 || got.length !== want.length || !crypto.timingSafeEqual(got, want)) { done({ code: -1, body: '' }); return }
      ask(method, url(secret), o.body, done)
    })
  })
}

module.exports = { helloProof, provenRequest }
