#!/usr/bin/env node
'use strict';
const net = require('node:net');
const { loadConfig } = require('./config');
const { State } = require('./state');
const { PCID_RE } = require('./ids');

const USAGE = 'usage: hubpipe run | enrol | list | block <pcid> | unblock <pcid> | forget <pcid> | status  [--config <file>]';
const PASS_USAGE = 'usage: hubpipe run | list | block <pcid> | unblock <pcid> | forget <pcid> | status | top | retention [--force]  [--config <file>]';
const PASS_ONLY = "this relay admits PCs by the issuer's pass";

function ask(socketPath, req, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(socketPath);
    let buf = '';
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('timeout')); }, timeoutMs);
    sock.setEncoding('utf8');
    sock.on('connect', () => sock.write(JSON.stringify(req) + '\n'));
    sock.on('data', (d) => { buf += d; });
    sock.on('end', () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(buf)); } catch (err) { reject(err); }
    });
    sock.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

function offline(config, req) {
  const state = new State(config.stateFile, { days: config.admission === 'pass' }).load();
  switch (req.cmd) {
    case 'top': return { ok: false, err: 'not running' };
    case 'retention': return { ok: true, ...state.retention({ force: req.force === true }) };
    case 'enrol': return { ok: true, code: state.newEnrol() };
    case 'list':
      return { ok: true, pcs: state.list().map((r) => ({ pcid: r.pcid, online: false, created: r.created, lastSeen: r.lastSeen, blocked: r.blocked })) };
    case 'block': return state.setBlocked(req.pcid, true) ? { ok: true } : { ok: false, err: 'unknown-pc' };
    case 'unblock': return state.setBlocked(req.pcid, false) ? { ok: true } : { ok: false, err: 'unknown-pc' };
    case 'forget': return state.forget(req.pcid) ? { ok: true } : { ok: false, err: 'unknown-pc' };
    case 'status': return { ok: false, err: 'not running' };
    default: return { ok: false, err: 'unknown-command' };
  }
}

const when = (ms) => (typeof ms === 'string' ? ms : ms ? new Date(ms).toISOString() : '-');

function show(cmd, r, out, err) {
  if (cmd === 'enrol') {
    out(r.code);
    err('(one-time enrolment code, valid 24 hours)');
  } else if (cmd === 'list') {
    if (!r.pcs.length) out('no PCs');
    for (const p of r.pcs) {
      out(`${p.pcid}  ${p.online ? 'online ' : 'offline'}${p.blocked ? '  BLOCKED' : ''}  first ${when(p.created)}  last ${when(p.lastSeen)}`);
    }
  } else if (cmd === 'status') {
    out(`version ${r.v}, up ${r.uptime} s, listening on ${r.port} (phones use ${r.publicPort})`);
    out(`connections ${r.connections}, PCs online ${r.sessions}, phones ${r.phones}, idle data ${r.idleData}`);
    out(`since start: phones ${r.counts.phones}, refused ${r.counts.refused}, unknown names ${r.counts.unknownName}, bad hellos ${r.counts.helloFailed}`);
    if (r.passRefused) {
      const p = r.passRefused;
      out(`pass refusals in the last hour: signature ${p.signature}, expired ${p.expired}, other ${p.other}`);
    }
    if (r.retention && r.retention.held) {
      out(`retention HELD on ${r.retention.day}: it would delete ${r.retention.count} of ${r.retention.of} PCs; check the clock, then: hubpipe retention --force`);
    }
  } else if (cmd === 'top') {
    out(`today ${r.day} (UTC), since the relay started`);
    if (!r.pcs.length) out('no PCs');
    for (const p of r.pcs) out(`${p.pcid}  bytes ${p.bytes}  phones ${p.phones}  limit notices ${p.notices}`);
  } else if (cmd === 'retention') {
    if (r.held) out(`held: it would delete ${r.count} of ${r.of} PCs (more than half); check the clock, then: hubpipe retention --force`);
    else out(`deleted ${r.count} of ${r.of} PCs`);
  } else {
    out('done');
  }
}

async function runCli(argv, { out = console.log, err = console.error, config: given, askRelay = ask } = {}) {
  const args = [...argv];
  let configFile;
  const ci = args.indexOf('--config');
  if (ci >= 0) { configFile = args[ci + 1]; args.splice(ci, 2); }
  const [cmd, pcid] = args;
  if (!cmd) { err(USAGE); return 2; }
  const config = given || loadConfig(configFile);
  if (cmd === 'run') {
    await require('./main').runMain(config);
    return null;
  }
  const byPass = config.admission === 'pass';
  if (byPass && cmd === 'enrol') { err(PASS_ONLY); return 1; }
  const cmds = byPass ? ['list', 'block', 'unblock', 'forget', 'status', 'top', 'retention'] : ['enrol', 'list', 'block', 'unblock', 'forget', 'status'];
  if (!cmds.includes(cmd)) { err(byPass ? PASS_USAGE : USAGE); return 2; }
  if (cmd === 'retention' && !(pcid === undefined || (pcid === '--force' && args.length === 2))) { err(PASS_USAGE); return 2; }
  if (['block', 'unblock', 'forget'].includes(cmd) && !(pcid && PCID_RE.test(pcid))) {
    err('a pcid is 20 characters, a-z and 2-7');
    return 2;
  }
  const req = cmd === 'retention' ? { cmd, force: pcid === '--force' } : { cmd, pcid };
  const notThere = (e) => ['ENOENT', 'ECONNREFUSED'].includes(e.code);
  let r;
  try {
    r = await askRelay(config.adminSocket, req);
    for (let i = 0; r && r.err === 'stopping' && i < 60; i++) {
      await new Promise((ok) => setTimeout(ok, 250));
      r = await askRelay(config.adminSocket, req);
    }
  } catch (e) {
    if (!notThere(e)) { err(`relay did not answer: ${e.code || e.message}`); return 1; }
    r = offline(config, req);
    let late = null;
    if (r.ok && cmd !== 'list' && cmd !== 'retention') {
      try { late = await askRelay(config.adminSocket, req); } catch (e2) { if (!notThere(e2)) { err(`relay did not answer: ${e2.code || e2.message}`); return 1; } }
    }
    if (late) {
      r = cmd === 'forget' && !late.ok && late.err === 'unknown-pc' ? r : late;
    } else if (r.ok && cmd !== 'list' && !(cmd === 'retention' && (r.held || !r.count))) {
      err('(the relay is not running; the state file was changed directly)');
    }
  }
  if (!r.ok) { err(r.err); return 1; }
  show(cmd, r, out, err);
  return 0;
}

if (require.main === module) {
  runCli(process.argv.slice(2)).then((code) => { if (code !== null) process.exitCode = code; },
    (e) => { console.error(e.message); process.exitCode = 1; });
}

module.exports = { runCli };
