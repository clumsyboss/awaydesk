'use strict';
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { readClientHello } = require('../src/hello');

const name = process.argv[2];
if (!/^[a-z0-9-]+$/.test(name || '')) { console.error('usage: record-hellos.js <name>'); process.exit(2); }
const dir = path.join(__dirname, '..', 'test', 'fixtures', 'hellos');
fs.mkdirSync(dir, { recursive: true });

const server = net.createServer((socket) => {
  readClientHello(socket, { maxBytes: 16384, timeoutMs: 15000 }).then(({ serverName, bytes }) => {
    fs.writeFileSync(path.join(dir, `${name}.bin`), bytes);
    console.log(`${name}: ${bytes.length} bytes, server name ${serverName}`);
    socket.destroy();
    server.close();
  }, (err) => { console.error(`${name}: ${err.message}`); socket.destroy(); });
});
server.listen(9431, '127.0.0.1');
setTimeout(() => { console.error(`${name}: nothing arrived`); process.exit(1); }, 30000).unref();
