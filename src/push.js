const fs = require('fs')
const path = require('path')
const webpush = require('web-push')

const DEFAULT_PREFS = { needsYou: true, finished: true, onlyWhenAway: true, logins: true, limits: true, scheduled: true }
const SUBJECT = process.env.CLAUDE_HUB_PUSH_SUBJECT || 'mailto:claude-hub@example.com'
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

function cleanSubscription(s) {
  if (!isObj(s) || typeof s.endpoint !== 'string' || s.endpoint.length > 2000 || !isObj(s.keys)) return null
  try { if (new URL(s.endpoint).protocol !== 'https:') return null } catch { return null }
  const { p256dh, auth } = s.keys
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 200 || auth.length > 100) return null
  return { endpoint: s.endpoint, keys: { p256dh, auth } }
}

function cleanPrefs(p, base) {
  const out = Object.assign({}, base || DEFAULT_PREFS)
  if (isObj(p)) for (const k of Object.keys(DEFAULT_PREFS)) if (typeof p[k] === 'boolean') out[k] = p[k]
  return out
}

class Push {
  constructor(file, opts) {
    this.file = file
    this.send = (opts && opts.send) || webpush.sendNotification
  }

  read() {
    try {
      const j = JSON.parse(fs.readFileSync(this.file, 'utf8'))
      if (isObj(j)) return { vapid: isObj(j.vapid) ? j.vapid : null, devices: isObj(j.devices) ? j.devices : {} }
    } catch {  }
    return { vapid: null, devices: {} }
  }

  write(d) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true })
    const tmp = this.file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }

  vapid() {
    const d = this.read()
    if (d.vapid && d.vapid.publicKey && d.vapid.privateKey) return d.vapid
    d.vapid = webpush.generateVAPIDKeys()
    this.write(d)
    return d.vapid
  }

  publicKey() { return this.vapid().publicKey }

  stateFor(deviceId) {
    const dev = deviceId && this.read().devices[deviceId]
    return { on: !!dev, prefs: dev ? cleanPrefs(dev.prefs) : Object.assign({}, DEFAULT_PREFS) }
  }

  devices() {
    return Object.entries(this.read().devices).map(([id, d]) => ({ id, prefs: cleanPrefs(d.prefs) }))
  }

  subscribe(deviceId, subscription, prefs) {
    const sub = cleanSubscription(subscription)
    if (!deviceId || !sub) return false
    const d = this.read()
    d.devices[deviceId] = { subscription: sub, prefs: cleanPrefs(prefs), at: Date.now() }
    this.write(d)
    return true
  }

  setPrefs(deviceId, prefs) {
    const d = this.read()
    if (!d.devices[deviceId]) return false
    d.devices[deviceId].prefs = cleanPrefs(prefs, cleanPrefs(d.devices[deviceId].prefs))
    this.write(d)
    return true
  }

  unsubscribe(deviceId) {
    const d = this.read()
    if (!d.devices[deviceId]) return false
    delete d.devices[deviceId]
    this.write(d)
    return true
  }

  async notify(deviceId, payload, urgent) {
    const dev = this.read().devices[deviceId]
    if (!dev) return false
    const { publicKey, privateKey } = this.vapid()
    try {
      await this.send(dev.subscription, JSON.stringify(payload), {
        vapidDetails: { subject: SUBJECT, publicKey, privateKey },
        TTL: 60 * 60,
        urgency: urgent ? 'high' : 'normal',
        timeout: 15000,
      })
      return true
    } catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) this.unsubscribe(deviceId)
      return false
    }
  }
}

module.exports = { Push, cleanSubscription, cleanPrefs, DEFAULT_PREFS }
