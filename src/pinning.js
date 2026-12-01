const POLL_MS = 1000
const GIVE_UP_MS = 3 * 60 * 1000
const SWEEP_MS = 10 * 1000

class PhonePins {
  constructor(opts) {
    const o = opts || {}
    this.switcher = o.switcher
    this.onResult = o.onResult || (() => {})
    this.log = o.log || (() => {})
    this.pollMs = o.pollMs || POLL_MS
    this.giveUpMs = o.giveUpMs || GIVE_UP_MS
    this.sweepMs = o.sweepMs || SWEEP_MS
    this.waiting = new Map()
    this.timer = null
    this.sweptAt = 0
  }

  start(kind, chat, account, device) {
    if (this.waiting.has(chat.id)) return { ok: false, text: 'A pin request for this chat is still waiting for VS Code.' }
    const r = this.switcher.requestPin(kind, chat.sessionId, account, device)
    if (!r.ok) return r
    this.waiting.set(chat.id, { chatId: chat.id, kind, account: kind === 'pinChat' ? account : null, requestId: r.id, since: Date.now() })
    this.log((kind === 'pinChat' ? 'asked VS Code to pin a chat to ' + account : 'asked VS Code to unpin a chat') + ' from the phone')
    this.arm()
    return { ok: true }
  }

  pending() {
    return [...this.waiting.values()].map((w) => ({ chatId: w.chatId, kind: w.kind, account: w.account, since: w.since }))
  }

  arm() {
    if (this.timer) return
    this.timer = setInterval(() => this.poll(), this.pollMs)
    if (this.timer.unref) this.timer.unref()
  }

  poll() {
    const now = Date.now()
    if (now - this.sweptAt >= this.sweepMs) { this.sweptAt = now; this.switcher.sweepRequests() }
    for (const w of [...this.waiting.values()]) {
      const r = this.switcher.pinResult(w.requestId)
      if (r) this.finish(w, { ok: !!r.ok, state: r.state || (r.ok ? 'pinned' : 'failed'), text: String(r.text || '') })
      else if (now - w.since >= this.giveUpMs) {
        this.finish(w, { ok: false, state: 'timeout', text: 'VS Code didn\'t answer in 3 minutes. Is it open on the PC? Try again once it is.' })
      }
    }
    if (!this.waiting.size) this.close()
  }

  finish(w, result) {
    this.waiting.delete(w.chatId)
    this.log('pin request from the phone ended: ' + result.state)
    try { this.onResult(Object.assign({ chatId: w.chatId, kind: w.kind, account: w.account }, result)) } catch (e) { this.log('pin result: ' + (e && e.message)) }
  }

  close() {
    clearInterval(this.timer)
    this.timer = null
  }
}

module.exports = { PhonePins, GIVE_UP_MS }
