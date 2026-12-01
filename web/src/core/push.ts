export type PushPrefs = {
  needsYou: boolean
  finished: boolean
  onlyWhenAway: boolean
  logins: boolean
  limits: boolean
  scheduled: boolean
}

export type PushState = { key: string | null; on: boolean; prefs: PushPrefs }

export function pushUnavailable(): string | null {
  if (!window.isSecureContext)
    return "Notifications need the hub's HTTPS address (the one ending in .ts.net)."
  if (
    !("serviceWorker" in navigator) ||
    !("PushManager" in window) ||
    !("Notification" in window)
  )
    return "This browser can't show notifications from a web app. On iPhone, add the app to the Home Screen first."
  if (Notification.permission === "denied")
    return "Notifications are blocked for this site in the browser's settings."
  return null
}

export function registerWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return
  navigator.serviceWorker.register("/sw.js").catch(() => {
  })
}

export async function subscribe(
  publicKey: string
): Promise<PushSubscriptionJSON> {
  if ((await Notification.requestPermission()) !== "granted")
    throw new Error("Notifications weren't allowed.")
  const reg = await navigator.serviceWorker.ready
  const existing = await reg.pushManager.getSubscription()
  const sub =
    existing ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: fromBase64Url(publicKey),
    }))
  return sub.toJSON()
}

export async function clearShown() {
  const reg = await navigator.serviceWorker?.getRegistration()
  for (const n of (await reg?.getNotifications()) ?? []) n.close()
}

export async function unsubscribe() {
  const reg = await navigator.serviceWorker.getRegistration()
  const sub = await reg?.pushManager.getSubscription()
  await sub?.unsubscribe()
}

function fromBase64Url(s: string) {
  const b64 = (s + "=".repeat((4 - (s.length % 4)) % 4))
    .replace(/-/g, "+")
    .replace(/_/g, "/")
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}
