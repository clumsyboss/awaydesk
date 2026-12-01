'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const { parseClientHello, readClientHello, HelloReader } = require('../src/hello');
const { buildHandshake, records, ext } = require('./helpers/hellos');

const FIX = path.join(__dirname, 'fixtures', 'hellos');

test('recorded hellos from real clients give the server name', () => {
  const files = fs.readdirSync(FIX).filter((f) => f.endsWith('.bin'));
  assert.ok(files.length >= 5, 'recorded hellos present');
  for (const f of files) {
    const buf = fs.readFileSync(path.join(FIX, f));
    const r = parseClientHello(buf);
    assert.strictEqual(r.status, 'ok', f);
    assert.strictEqual(r.serverName, 'relay.pipe.test', f);
    for (let n = 1; n < r.used; n += 37) assert.strictEqual(parseClientHello(buf.subarray(0, n)).status, 'more', `${f} prefix ${n}`);
  }
});

test('built hello in one record', () => {
  const r = parseClientHello(records(buildHandshake({ serverName: 'Relay.Pipe.TEST' })));
  assert.deepStrictEqual([r.status, r.serverName], ['ok', 'relay.pipe.test']);
});

test('hello split over two TLS records', () => {
  const hs = buildHandshake({ padding: 300 });
  const buf = records(hs, Math.ceil(hs.length / 2));
  assert.strictEqual(buf.readUInt16BE(3), Math.ceil(hs.length / 2));
  const r = parseClientHello(buf);
  assert.deepStrictEqual([r.status, r.serverName, r.used], ['ok', 'relay.pipe.test', buf.length]);
});

test('hello split over several records, header split across records', () => {
  const hs = buildHandshake({ padding: 100 });
  const buf = Buffer.concat([records(hs.subarray(0, 9), 3), records(hs.subarray(9))]);
  const r = parseClientHello(buf);
  assert.deepStrictEqual([r.status, r.serverName], ['ok', 'relay.pipe.test']);
});

test('a hello cut into more than MAX_RECORDS records is refused', () => {
  const buf = records(buildHandshake({ padding: 100 }), 3);
  assert.strictEqual(parseClientHello(buf).reason, 'too-many-records');
});

test('a hello in 1-byte pieces costs about the same work as one in a single piece', () => {
  const buf = records(buildHandshake({ padding: 2600 }), 1000);
  const whole = new HelloReader();
  assert.strictEqual(whole.push(buf).status, 'ok');
  const pieces = new HelloReader();
  let r;
  for (let i = 0; i < buf.length; i++) r = pieces.push(buf.subarray(i, i + 1));
  assert.strictEqual(r.status, 'ok');
  assert.ok(whole.work <= 10 * buf.length, `one piece: ${whole.work}`);
  assert.ok(pieces.work <= 10 * buf.length, `1-byte pieces: ${pieces.work} for ${buf.length} bytes`);

  const tiny = records(buildHandshake({ padding: 2600 }), 1);
  const evil = new HelloReader();
  let e = { status: 'more' };
  let fed = 0;
  while (e.status === 'more' && fed < tiny.length) { e = evil.push(tiny.subarray(fed, fed + 1)); fed++; }
  assert.strictEqual(e.reason, 'too-many-records');
  assert.ok(evil.work <= 10 * fed + 1024, `work ${evil.work} for ${fed} bytes`);
});

test('hello split over several TCP chunks through the socket helper', async () => {
  const buf = records(buildHandshake({ padding: 500 }), 200);
  const s = new PassThrough();
  const p = readClientHello(s, { maxBytes: 16384, timeoutMs: 2000 });
  for (let i = 0; i < buf.length; i += 7) s.write(buf.subarray(i, i + 7));
  const r = await p;
  assert.strictEqual(r.serverName, 'relay.pipe.test');
  assert.ok(r.bytes.equals(buf));
});

test('bytes after the hello are kept for forwarding', async () => {
  const hello = records(buildHandshake());
  const extra = Buffer.from('more');
  const s = new PassThrough();
  const p = readClientHello(s, {});
  s.write(Buffer.concat([hello, extra]));
  const r = await p;
  assert.ok(r.bytes.equals(Buffer.concat([hello, extra])));
});

test('oversized hello is refused', () => {
  const r = parseClientHello(records(buildHandshake({ padding: 17000 })));
  assert.deepStrictEqual(r, { status: 'bad', reason: 'too-big' });
  const hs = buildHandshake({ padding: 20000 });
  assert.strictEqual(parseClientHello(records(hs).subarray(0, 100)).reason, 'too-big');
  assert.strictEqual(parseClientHello(records(buildHandshake({ padding: 900 })), 512).reason, 'too-big');
});

test('no server name, empty extensions, no extensions', () => {
  assert.deepStrictEqual(parseClientHello(records(buildHandshake({ serverName: null }))).serverName, null);
  assert.deepStrictEqual(parseClientHello(records(buildHandshake({ noExtensions: true }))).serverName, null);
});

test('not TLS: first byte other than 0x16 and plain HTTP', () => {
  assert.deepStrictEqual(parseClientHello(Buffer.from('G')), { status: 'bad', reason: 'not-tls' });
  assert.strictEqual(parseClientHello(Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n')).reason, 'not-tls');
  assert.strictEqual(parseClientHello(Buffer.from([0x17, 3, 3, 0, 1, 0])).reason, 'not-tls');
});

test('malformed hellos are refused', () => {
  const hs = buildHandshake();
  const two = records(hs, 40);
  const bad = Buffer.from(two);
  bad[5 + 40] = 0x17;
  assert.strictEqual(parseClientHello(bad).reason, 'not-handshake');
  assert.strictEqual(parseClientHello(Buffer.from([0x16, 3, 1, 0, 0])).reason, 'record-length');
  assert.strictEqual(parseClientHello(Buffer.from([0x16, 3, 1, 0x40, 1])).reason, 'record-length');
  const notCh = Buffer.from(hs); notCh[0] = 2;
  assert.strictEqual(parseClientHello(records(notCh)).reason, 'not-client-hello');
  assert.strictEqual(parseClientHello(records(buildHandshake({ serverName: ['a.pipe.test', 'b.pipe.test'] }))).reason, 'malformed');
  assert.strictEqual(parseClientHello(records(buildHandshake({ extraExts: [ext(43, Buffer.from([2, 3, 4]))] }))).reason, 'malformed');
  const cut = Buffer.from(hs); cut.writeUIntBE(cut.readUIntBE(1, 3) - 3, 1, 3);
  assert.strictEqual(parseClientHello(records(cut.subarray(0, cut.length - 3))).reason, 'malformed');
});

test('server names with odd characters count as none', () => {
  assert.strictEqual(parseClientHello(records(buildHandshake({ serverName: 'a b.pipe.test' }))).serverName, null);
  assert.strictEqual(parseClientHello(records(buildHandshake({ serverName: 'relay.pipe.test\u0000' }))).serverName, null);
});

test('socket helper: slow hello times out, close and garbage reject', async () => {
  const slow = new PassThrough();
  const t0 = Date.now();
  const p = readClientHello(slow, { timeoutMs: 200 });
  slow.write(records(buildHandshake()).subarray(0, 10));
  await assert.rejects(p, /timeout/);
  assert.ok(Date.now() - t0 < 1000);

  const closed = new PassThrough();
  const p2 = readClientHello(closed, {});
  closed.end(Buffer.from([0x16, 3]));
  await assert.rejects(p2, /closed/);

  const http = new PassThrough();
  const p3 = readClientHello(http, {});
  http.write('GET /');
  await assert.rejects(p3, /not-tls/);

  const big = new PassThrough();
  const p4 = readClientHello(big, { maxBytes: 1000 });
  big.write(records(buildHandshake({ padding: 3000 }), 400));
  await assert.rejects(p4, /too-big/);
});
