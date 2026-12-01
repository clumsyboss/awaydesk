'use strict';
const { performance } = require('node:perf_hooks');

const steady = () => performance.now();

class Buckets {
  constructor({ perSecond, burst }, now = steady) {
    this.rate = perSecond;
    this.burst = burst;
    this.now = now;
    this.map = new Map();
  }

  take(key) {
    const t = this.now();
    let b = this.map.get(key);
    if (!b) {
      b = { tokens: this.burst, at: t };
      this.map.set(key, b);
    } else {
      b.tokens = Math.min(this.burst, b.tokens + (Math.max(0, t - b.at) / 1000) * this.rate);
      b.at = t;
    }
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  sweep() {
    const t = this.now();
    for (const [key, b] of this.map) {
      if (b.tokens + (Math.max(0, t - b.at) / 1000) * this.rate >= this.burst) this.map.delete(key);
    }
  }

  get size() { return this.map.size; }
}

class Counters {
  constructor() { this.map = new Map(); }
  get(key) { return this.map.get(key) || 0; }
  inc(key) { this.map.set(key, this.get(key) + 1); }
  dec(key) {
    const v = this.get(key) - 1;
    if (v > 0) this.map.set(key, v); else this.map.delete(key);
  }
  get size() { return this.map.size; }
}

class AddrGate {
  constructor({ perAddr, perBlock, rateAddr, rateBlock }, now = steady) {
    this.perAddr = perAddr;
    this.perBlock = perBlock;
    this.addrs = new Counters();
    this.blocks = new Counters();
    this.rateAddr = new Buckets(rateAddr, now);
    this.rateBlock = new Buckets(rateBlock, now);
  }

  admit(key, block) {
    if (this.addrs.get(key) >= this.perAddr) return 'addr-connections';
    if (block && this.blocks.get(block) >= this.perBlock) return 'block-connections';
    if (!this.rateAddr.take(key)) return 'addr-rate';
    if (block && !this.rateBlock.take(block)) return 'block-rate';
    this.addrs.inc(key);
    if (block) this.blocks.inc(block);
    return null;
  }

  release(key, block) {
    this.addrs.dec(key);
    if (block) this.blocks.dec(block);
  }

  sweep() { this.rateAddr.sweep(); this.rateBlock.sweep(); }

  get size() { return this.addrs.size; }
}

class DailyBytes {
  constructor(limit, now = Date.now) {
    this.limit = limit;
    this.now = now;
    this.day = this.today();
    this.map = new Map();
  }
  today() { return Math.floor(this.now() / 86400000); }
  add(key, n) {
    if (!this.limit) return true;
    const d = this.today();
    if (d !== this.day) { this.day = d; this.map.clear(); }
    const v = (this.map.get(key) || 0) + n;
    this.map.set(key, v);
    return v <= this.limit;
  }
  over(key) {
    if (!this.limit) return false;
    if (this.today() !== this.day) return false;
    return (this.map.get(key) || 0) > this.limit;
  }
}

class DayTop {
  constructor(now = Date.now) {
    this.now = now;
    this.day = this.today();
    this.map = new Map();
  }
  today() { return Math.floor(this.now() / 86400000); }
  entry(pcid) {
    const d = this.today();
    if (d !== this.day) { this.day = d; this.map.clear(); }
    let e = this.map.get(pcid);
    if (!e) { e = { bytes: 0, phones: 0, notices: 0 }; this.map.set(pcid, e); }
    return e;
  }
  bytes(pcid, n) { this.entry(pcid).bytes += n; }
  phone(pcid) { this.entry(pcid).phones++; }
  notice(pcid) { this.entry(pcid).notices++; }
  list() {
    if (this.today() !== this.day) { this.day = this.today(); this.map.clear(); }
    return [...this.map].map(([pcid, e]) => ({ pcid, ...e })).sort((a, b) => b.bytes - a.bytes || (a.pcid < b.pcid ? -1 : 1));
  }
}

module.exports = { Buckets, Counters, AddrGate, DailyBytes, DayTop };
