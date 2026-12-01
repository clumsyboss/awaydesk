'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { passKeyObjects } = require('./pass');

const DEFAULT_FILE = '/etc/hubpipe/config.json';

const DEFAULTS = {
  domain: null,
  relayHost: null,
  acmeDirectory: null,
  contactEmail: null,
  stateDir: '/var/lib/hubpipe',
  adminSocket: '/run/hubpipe/admin.sock',
  listen: { host: '::', port: 443, httpHost: null, httpPort: 80 },
  publicPort: null,
  admission: 'enrol',
  issuerPassKeys: [],
  tls: { certFile: null, keyFile: null, watchMs: 30000 },
  session: {
    pool: 4,
    maxStreams: 64,
    pingEvery: 25,
    deadAfterMs: 60000,
    signInMs: 10000,
    needWaitMs: 5000,
    startAckMs: 3000,
    startTries: 3,
  },
  limits: {
    helloBytes: 16384,
    helloMs: 5000,
    streamsPerPc: 64,
    ratePerPc: { perSecond: 20, burst: 60 },
    streamsPerAddr: 20,
    ratePerAddr: { perSecond: 5, burst: 20 },
    idleExtra: 4,
    bytesPerDay: 0,
    signInPerMinute: 10,
    maxConnections: 6000,
    connsPerAddr: 50,
    connsPerBlock: 200,
    newConnsPerAddr: { perSecond: 50, burst: 200 },
    newConnsPerBlock: { perSecond: 200, burst: 800 },
    requestMs: 15000,
    httpConnections: 256,
    httpConnsPerAddr: 8,
    httpConnsPerBlock: 16,
    labelChanges: { perSecond: 1 / 60, burst: 5 },
    maxSessions: 1000,
  },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = merge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

const HOST_RE = /^(?=.{1,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

function checkLimits(L) {
  if (!L || typeof L !== 'object' || Array.isArray(L)) throw new Error('config: limits must be an object');
  const num = (v) => typeof v === 'number' && Number.isFinite(v);
  for (const [k, d] of Object.entries(DEFAULTS.limits)) {
    const v = L[k];
    if (typeof d === 'number') {
      if (!num(v) || v < 0) throw new Error(`config: limits.${k} must be a number, 0 or more`);
    } else if (!v || typeof v !== 'object' || Array.isArray(v) || !num(v.perSecond) || v.perSecond <= 0 || !num(v.burst) || v.burst < 1) {
      throw new Error(`config: limits.${k} must be { "perSecond": a number above 0, "burst": 1 or more }`);
    }
  }
}

function makeConfig(over) {
  const c = merge(DEFAULTS, over);
  checkLimits(c.limits);
  if (typeof c.domain !== 'string') throw new Error('config: domain is required');
  c.domain = c.domain.toLowerCase();
  c.relayHost = (c.relayHost || `relay.${c.domain}`).toLowerCase();
  if (!HOST_RE.test(c.domain)) throw new Error('config: domain is not a host name');
  if (!HOST_RE.test(c.relayHost)) throw new Error('config: relayHost is not a host name');
  if (!c.relayHost.endsWith(`.${c.domain}`)) throw new Error('config: relayHost must be under domain');
  const hasStatic = !!(c.tls && c.tls.certFile && c.tls.keyFile);
  if (!hasStatic && !c.acmeDirectory) throw new Error('config: acmeDirectory or tls.certFile and tls.keyFile are required');
  for (const k of ['port', 'httpPort']) {
    const v = c.listen[k];
    if (!Number.isInteger(v) || v < 0 || v > 65535 || (k === 'port' && v === 0)) throw new Error(`config: listen.${k} is not a port`);
  }
  if (!c.listen.httpHost) c.listen.httpHost = c.listen.host;
  if (!c.publicPort) c.publicPort = c.listen.port;
  if (!hasStatic && !c.listen.httpPort) throw new Error('config: ACME needs listen.httpPort');
  if (c.admission !== 'enrol' && c.admission !== 'pass') throw new Error('config: admission must be "enrol" or "pass"');
  if (!Array.isArray(c.issuerPassKeys) || c.issuerPassKeys.length > 2) throw new Error('config: issuerPassKeys must be a list of at most two keys');
  if (c.admission === 'pass' && !c.issuerPassKeys.length) throw new Error('config: admission "pass" needs issuerPassKeys');
  passKeyObjects(c.issuerPassKeys);
  c.stateFile = path.join(c.stateDir, 'state.json');
  return c;
}

function loadConfig(file = process.env.HUBPIPE_CONFIG || DEFAULT_FILE) {
  return makeConfig(JSON.parse(fs.readFileSync(file, 'utf8')));
}

module.exports = { DEFAULTS, makeConfig, loadConfig, DEFAULT_FILE };
