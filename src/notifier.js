const REPEAT_MS = 30 * 1000
const MIN_TURN_MS = 20 * 1000

class Notifier {
  constructor({ push, away, visible, log, now }) {
    this.now = now || Date.now
    this.push = push
    this.away = away
    this.visible = visible
    this.log = log || (() => {})
    this.sent = new Map()
    this.showing = new Map()
  }

  needsYou(chat, text) { this.tell('needsYou', chat, text, true) }

  finished(chat) { this.tell('finished', chat, 'Finished', false) }

  settled(chatId) {
    const tag = chatId + ':needsYou'
    for (const [deviceId, tags] of this.showing) {
      if (tags.delete(tag)) this.push.notify(deviceId, { type: 'clear', tag }, false)
    }
  }

  seen(deviceId) { this.showing.delete(deviceId) }

  test(deviceId) {
    return this.push.notify(deviceId, { title: 'Awaydesk', body: 'Notifications work on this device.', tag: 'test', url: '/' }, true)
  }

  async news(kind, payload, { own = false, urgent = false } = {}) {
    const now = this.now()
    for (const [k, at] of this.sent) if (now - at > REPEAT_MS) this.sent.delete(k)
    let meant = 0
    let delivered = 0
    for (const d of this.push.devices()) {
      if (!d.prefs[kind]) continue
      if (!own && d.prefs.onlyWhenAway && !this.away()) continue
      if (this.visible(d.id)) continue
      const key = [d.id, payload.tag, payload.body].join('\n')
      meant++
      if (this.sent.has(key)) { delivered++; continue }
      this.sent.set(key, now)
      const ok = await this.push.notify(d.id, payload, urgent)
      this.log((ok ? 'notified a device: ' : 'could not notify a device: ') + kind)
      if (ok) delivered++
      else this.sent.delete(key)
    }
    return { meant, delivered }
  }

  tell(kind, chat, text, urgent) {
    if (!chat || !chat.id) return
    const now = this.now()
    for (const [k, at] of this.sent) if (now - at > REPEAT_MS) this.sent.delete(k)
    const payload = { title: chat.title || 'A chat', body: text, tag: chat.id + ':' + kind, url: '/#s=' + chat.id }
    for (const d of this.push.devices()) {
      if (!d.prefs[kind]) continue
      if (!chat.own && d.prefs.onlyWhenAway && !this.away()) continue
      if (this.visible(d.id)) continue
      const key = [d.id, chat.id, kind, text].join('\n')
      if (this.sent.has(key)) continue
      this.sent.set(key, now)
      this.push.notify(d.id, payload, urgent).then((ok) => {
        if (ok) this.showing.set(d.id, (this.showing.get(d.id) || new Set()).add(payload.tag))
        this.log((ok ? 'notified a device: ' : 'couldn\'t notify a device: ') + kind)
      })
    }
  }
}

module.exports = { Notifier, REPEAT_MS, MIN_TURN_MS }
