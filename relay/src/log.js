'use strict';

const ALLOWED = new Set(['pc', 'session', 'client', 'code', 'count', 'v', 'reason', 'what', 'err', 'retryIn', 'notAfter']);

function clean(v) {
  if (typeof v === 'number' || typeof v === 'boolean') return v;
  return String(v).replace(/[^\x20-\x7e]/g, '?').slice(0, 120);
}

function createLog(write = (line) => process.stdout.write(line + '\n'), now = Date.now) {
  const limitSeen = new Map();
  const log = (event, fields = {}) => {
    const out = { at: new Date(now()).toISOString(), event: clean(event) };
    for (const [k, v] of Object.entries(fields)) {
      if (ALLOWED.has(k) && v !== undefined && v !== null) out[k] = clean(v);
    }
    write(JSON.stringify(out));
  };
  log.limit = (code, pcid) => {
    const key = pcid ? `${code}:${pcid}` : code;
    const t = now();
    const s = limitSeen.get(key);
    if (s && t - s.at < 60000) { s.count++; return; }
    const count = s ? s.count + 1 : 1;
    limitSeen.set(key, { count: 0, at: t });
    if (limitSeen.size > 10000) limitSeen.clear();
    log('limit', { code, pc: pcid ? pcid.slice(0, 6) : undefined, count });
  };
  return log;
}

function errCode(err) {
  return (err && (err.code || err.name)) || 'error';
}

module.exports = { createLog, errCode };
