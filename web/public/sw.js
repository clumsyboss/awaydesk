self.addEventListener("install", () => self.skipWaiting())
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()))

const UNREACHABLE_AFTER_MS = 25000
const UNREACHABLE_CSS =
  "body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;font:16px system-ui,sans-serif;background:#fff;color:#111}" +
  "main{max-width:22rem;padding:1.5rem;text-align:center}h1{font-size:1.25rem;margin:0 0 .5rem}p{margin:0 0 1.25rem;color:#555}" +
  "a{display:inline-block;padding:.6rem 1.2rem;border-radius:.6rem;background:#111;color:#fff;text-decoration:none;font-weight:600}" +
  "@media(prefers-color-scheme:dark){body{background:#111;color:#eee}p{color:#aaa}a{background:#eee;color:#111}}"
const UNREACHABLE_JS =
  "document.getElementById('again').addEventListener('click',function(e){e.preventDefault();location.reload()})"

async function sha256Source(text) {
  const bytes = new TextEncoder().encode(text)
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))
  let bin = ""
  for (const b of hash) bin += String.fromCharCode(b)
  return "'sha256-" + btoa(bin) + "'"
}

async function unreachablePage(url) {
  const path = new URL(url).pathname.replace(/[^A-Za-z0-9-._~/%]/g, "").replace(/^\/+/, "/")
  const html =
    "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">" +
    "<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<title>Can't reach your PC</title><style>" + UNREACHABLE_CSS + "</style></head><body><main>" +
    "<h1>Can't reach your PC</h1><p>It may be off, asleep or offline.</p>" +
    "<a id=\"again\" href=\"" + (path || "/") + "\">Try again</a></main><script>" + UNREACHABLE_JS + "</script></body></html>"
  const policy =
    "default-src 'none'; style-src " + (await sha256Source(UNREACHABLE_CSS)) +
    "; script-src " + (await sha256Source(UNREACHABLE_JS)) + "; base-uri 'none'; form-action 'none'"
  return new Response(html, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": policy,
      "X-Content-Type-Options": "nosniff",
    },
  })
}

async function pageLoad(request) {
  let timer
  try {
    const answer = await Promise.race([
      fetch(request),
      new Promise((_, no) => {
        timer = setTimeout(() => no(new Error("no answer")), UNREACHABLE_AFTER_MS)
      }),
    ])
    return answer.status === 502 || answer.status === 503 || answer.status === 504
      ? unreachablePage(request.url)
      : answer
  } catch {
    return unreachablePage(request.url)
  } finally {
    clearTimeout(timer)
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request
  if (request.mode !== "navigate" || request.method !== "GET") return
  event.respondWith(pageLoad(request))
})

self.addEventListener("push", (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  } catch {
    data = { body: event.data ? event.data.text() : "" }
  }
  if (data.type === "clear") {
    event.waitUntil(
      self.registration
        .getNotifications({ tag: data.tag })
        .then((shown) => shown.forEach((n) => n.close()))
    )
    return
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "Awaydesk", {
      body: data.body || "",
      tag: data.tag || undefined,
      renotify: !!data.tag,
      icon: "/icon-192.png",
      data: { url: typeof data.url === "string" && data.url.startsWith("/") ? data.url : "/" },
    })
  )
})

self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.url || "/", self.location.origin).href
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true })
      const open = windows.find((w) => new URL(w.url).origin === self.location.origin)
      if (open) {
        await open.focus()
        return open.navigate(url)
      }
      return self.clients.openWindow(url)
    })()
  )
})
