'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { base32, pcidOf, sha256Hex, signedString } = require('../src/ids');
const { buildStart } = require('../src/data');

const fixed = (text) => crypto.createHash('sha256').update(text, 'utf8').digest();

const seed = fixed('hubpipe test vector: ed25519 seed 1');
const pkcs8 = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
const privateKey = crypto.createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' });
const publicKey = crypto.createPublicKey(privateKey);
const pubRaw = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url');
const pcid = pcidOf(pubRaw);
const label = base32(fixed('hubpipe test vector: label 1').subarray(0, 16));
const domain = 'pipe.test';
const relayHost = `relay.${domain}`;
const nonce = fixed('hubpipe test vector: nonce 1').toString('base64url');
const signed = signedString(relayHost, pcid, nonce);
const sig = crypto.sign(null, Buffer.from(signed, 'utf8'), privateKey);

const v4 = { address: '203.0.113.7', port: 51234, stream: 1 };
const v6 = { address: '2001:db8::1:2', port: 443, stream: 0x01020304 };

const vectors = {
  about: 'Shared test vectors for hub-pipe contract v1. TEST KEY ONLY, never use for anything real. Made by scripts/make-vectors.js.',
  domain,
  relayHost,
  key: {
    seedHex: seed.toString('hex'),
    privateKeyPkcs8Pem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    pub: pubRaw.toString('base64url'),
    sha256OfPubHex: crypto.createHash('sha256').update(pubRaw).digest('hex'),
    pcid,
  },
  label: { label, labelHash: sha256Hex(label), pcHost: `${label}.${pcid}.${domain}`, certName: `*.${pcid}.${domain}` },
  signIn: {
    nonce,
    signedString: signed,
    signedStringHex: Buffer.from(signed, 'utf8').toString('hex'),
    sig: sig.toString('base64url'),
  },
  start: {
    ipv4: { ...v4, hex: buildStart(v4.address, v4.port, v4.stream).toString('hex') },
    ipv6: { ...v6, hex: buildStart(v6.address, v6.port, v6.stream).toString('hex') },
  },
};

const out = path.join(__dirname, '..', 'test', 'vectors.json');
fs.writeFileSync(out, JSON.stringify(vectors, null, 2) + '\n');
console.log(`wrote ${out}`);
