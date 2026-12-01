'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function findOpenssl() {
  if (process.env.HUBPIPE_TEST_OPENSSL) return process.env.HUBPIPE_TEST_OPENSSL;
  if (process.platform === 'win32') {
    const candidates = [
      'C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe',
      'C:\\Program Files\\Git\\usr\\bin\\openssl.exe',
    ];
    for (const c of candidates) if (fs.existsSync(c)) return c;
  }
  return 'openssl';
}

function run(openssl, args, cwd) {
  execFileSync(openssl, args, { cwd, stdio: ['ignore', 'ignore', 'pipe'] });
}

function makeCerts(leaves) {
  const openssl = findOpenssl();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubpipe-test-certs-'));
  run(openssl, ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', 'ca.key'], dir);
  run(openssl, ['req', '-x509', '-new', '-key', 'ca.key', '-sha256', '-days', '2',
    '-subj', '/CN=hubpipe test CA', '-out', 'ca.pem'], dir);
  const out = { dir, ca: fs.readFileSync(path.join(dir, 'ca.pem'), 'utf8'), leaves: {} };
  for (const leaf of leaves) {
    const n = leaf.name;
    run(openssl, ['ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', `${n}.key`], dir);
    run(openssl, ['req', '-new', '-key', `${n}.key`, '-subj', `/CN=${n}`, '-out', `${n}.csr`], dir);
    fs.writeFileSync(path.join(dir, `${n}.ext`),
      `subjectAltName=${leaf.sans.join(',')}\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=serverAuth\n`);
    run(openssl, ['x509', '-req', '-in', `${n}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key',
      '-CAcreateserial', '-days', '2', '-sha256', '-extfile', `${n}.ext`, '-out', `${n}.pem`], dir);
    out.leaves[n] = {
      key: fs.readFileSync(path.join(dir, `${n}.key`), 'utf8'),
      cert: fs.readFileSync(path.join(dir, `${n}.pem`), 'utf8'),
      keyFile: path.join(dir, `${n}.key`),
      certFile: path.join(dir, `${n}.pem`),
    };
  }
  out.cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

module.exports = { makeCerts };
