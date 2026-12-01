'use strict';
const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const https = require('node:https');
const { WebSocket, WebSocketServer } = require('ws');
const { makeCerts } = require('./helpers/certs');

const PORT = 9421;
const HOST = 'relay.pipe.test';

test('ClientHello read, put back, handed to an in-process HTTPS server', async (t) => {
  const certs = makeCerts([{ name: 'relay', sans: [`DNS:${HOST}`] }]);
  t.after(() => certs.cleanup());

  const httpsServer = https.createServer({ key: certs.leaves.relay.key, cert: certs.leaves.relay.cert },
    (req, res) => { res.end(`ok ${req.url}`); });
  const wss = new WebSocketServer({ server: httpsServer });
  wss.on('connection', (ws) => ws.on('message', (m) => ws.send(`echo ${m}`)));

  let handedOver = 0;
  const front = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (buf.length >= 5 && buf.length >= 5 + buf.readUInt16BE(3)) {
        socket.removeListener('data', onData);
        socket.pause();
        assert.strictEqual(buf[0], 0x16);
        socket.unshift(buf);
        handedOver++;
        httpsServer.emit('connection', socket);
      }
    };
    socket.on('data', onData);
  });
  await new Promise((r) => front.listen(PORT, '127.0.0.1', r));
  t.after(() => new Promise((r) => { wss.close(); httpsServer.close(); front.close(r); }));

  const body = await new Promise((resolve, reject) => {
    const req = https.get({ host: '127.0.0.1', port: PORT, servername: HOST, ca: certs.ca,
      path: '/hello', headers: { host: HOST }, agent: false }, (res) => {
      let s = ''; res.on('data', (d) => { s += d; }); res.on('end', () => resolve(s));
    });
    req.on('error', reject);
  });
  assert.strictEqual(body, 'ok /hello');

  const reply = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`wss://${HOST}:${PORT}/ws`, { ca: certs.ca, servername: HOST,
      lookup: (h, o, cb) => (o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)) });
    ws.on('open', () => ws.send('hi'));
    ws.on('message', (m) => { resolve(String(m)); ws.close(); });
    ws.on('error', reject);
  });
  assert.strictEqual(reply, 'echo hi');
  assert.strictEqual(handedOver, 2);
});
