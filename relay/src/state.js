'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { PCID_RE, HEX64_RE, ENROL_RE, sha256Hex, hexEqual, newEnrolCode, fromB64url } = require('./ids');

const ENROL_LIFETIME_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RETENTION_DAYS = 180;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

function dayOf(ms) { return new Date(ms).toISOString().slice(0, 10); }
function isDay(s) {
  if (typeof s !== 'string' || !DAY_RE.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return Number.isFinite(t) && dayOf(t) === s;
}
function daysBetween(a, b) { return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS); }
function toDay(v) {
  if (isDay(v)) return v;
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 8.64e15) return dayOf(v);
  return null;
}

class State {
  constructor(file, { now = Date.now, days = false } = {}) {
    this.file = file;
    this.now = now;
    this.days = days;
    this.pcs = Object.create(null);
    this.enrol = [];
  }

  load() {
    let raw;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (err) {
      if (err.code === 'ENOENT') return this;
      throw err;
    }
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') throw new Error('state file is not an object');
    this.pcs = Object.create(null);
    for (const [pcid, r] of Object.entries(data.pcs || {})) {
      if (!PCID_RE.test(pcid) || !r || typeof r !== 'object') throw new Error('bad record in state file');
      if (this.days && r.blocked === true && r.pub === undefined) {
        const created = toDay(r.created);
        if (!created) throw new Error('bad record in state file');
        this.pcs[pcid] = { created, blocked: true };
        continue;
      }
      if (!this.days && r.blocked === true && r.pub === undefined) {
        const why = 'bad record in state file: a block that only a pass relay keeps; set admission to pass, or remove that record';
        throw Object.assign(new Error(why), { code: why });
      }
      const pub = fromB64url(r.pub);
      if (!pub || pub.length !== 32) throw new Error('bad record in state file');
      if (!HEX64_RE.test(r.labelHash)) throw new Error('bad record in state file');
      if (this.days) {
        const created = toDay(r.created);
        const lastSeen = toDay(r.lastSeen);
        if (!created || !lastSeen) throw new Error('bad record in state file');
        this.pcs[pcid] = { pub: r.pub, labelHash: r.labelHash, created, lastSeen, blocked: r.blocked === true };
        continue;
      }
      this.pcs[pcid] = {
        pub: r.pub, labelHash: r.labelHash,
        created: Number(r.created) || 0, lastSeen: Number(r.lastSeen) || 0,
        blocked: r.blocked === true,
      };
    }
    this.enrol = [];
    for (const e of data.enrol || []) {
      if (e && HEX64_RE.test(e.hash) && Number.isFinite(e.expiresAt)) {
        this.enrol.push({ hash: e.hash, expiresAt: e.expiresAt });
      }
    }
    return this;
  }

  freeze() { this.frozen = true; }

  save() {
    if (this.frozen) return;
    const t = this.now();
    this.enrol = this.enrol.filter((e) => e.expiresAt > t);
    const body = JSON.stringify({ pcs: this.pcs, enrol: this.enrol }, null, 2) + '\n';
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeSync(fd, body);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.file);
  }

  get(pcid) { return Object.prototype.hasOwnProperty.call(this.pcs, pcid) ? this.pcs[pcid] : null; }
  list() { return Object.entries(this.pcs).map(([pcid, r]) => ({ pcid, ...r })); }

  signedIn(pcid, pub, labelHash) {
    const t = this.days ? dayOf(this.now()) : this.now();
    const r = this.get(pcid);
    if (r) {
      r.labelHash = labelHash;
      r.lastSeen = t;
    } else {
      this.pcs[pcid] = { pub, labelHash, created: t, lastSeen: t, blocked: false };
    }
    this.save();
  }

  setLabel(pcid, labelHash) {
    const r = this.get(pcid);
    if (!r) return false;
    r.labelHash = labelHash;
    this.save();
    return true;
  }

  touch(pcid) {
    const r = this.get(pcid);
    if (!r) return;
    if (this.days) {
      const d = dayOf(this.now());
      if (r.lastSeen === d) return;
      r.lastSeen = d;
    } else {
      r.lastSeen = this.now();
    }
    this.save();
  }

  retention({ force = false, keep = () => false } = {}) {
    const today = dayOf(this.now());
    const all = Object.keys(this.pcs);
    const old = all.filter((pcid) => {
      const r = this.pcs[pcid];
      return !r.blocked && !keep(pcid) && daysBetween(r.lastSeen, today) > RETENTION_DAYS;
    });
    if (!force && old.length >= 5 && old.length * 2 > all.length) return { held: true, count: old.length, of: all.length };
    for (const pcid of old) delete this.pcs[pcid];
    if (old.length) this.save();
    return { held: false, count: old.length, of: all.length };
  }

  setBlocked(pcid, blocked) {
    const r = this.get(pcid);
    if (!r) {
      if (!this.days || !blocked) return false;
      this.pcs[pcid] = { created: dayOf(this.now()), blocked: true };
    } else if (!blocked && r.pub === undefined) {
      delete this.pcs[pcid];
    } else {
      r.blocked = !!blocked;
    }
    this.save();
    return true;
  }

  forget(pcid) {
    if (!this.get(pcid)) return false;
    delete this.pcs[pcid];
    this.save();
    return true;
  }

  newEnrol() {
    const code = newEnrolCode();
    this.enrol.push({ hash: sha256Hex(code), expiresAt: this.now() + ENROL_LIFETIME_MS });
    this.save();
    return code;
  }

  findEnrol(code) {
    if (typeof code !== 'string' || !ENROL_RE.test(code)) return -1;
    const h = sha256Hex(code);
    const t = this.now();
    let found = -1;
    this.enrol.forEach((e, i) => { if (hexEqual(e.hash, h) && e.expiresAt > t) found = i; });
    return found;
  }

  enrolValid(code) { return this.findEnrol(code) >= 0; }

  useEnrol(code) {
    const i = this.findEnrol(code);
    if (i < 0) return false;
    this.enrol.splice(i, 1);
    this.save();
    return true;
  }
}

module.exports = { State, ENROL_LIFETIME_MS, RETENTION_DAYS, dayOf, isDay, daysBetween };
