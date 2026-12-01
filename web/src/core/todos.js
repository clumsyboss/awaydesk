const STATUSES = new Set(["pending", "in_progress", "completed"])
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v)
const str = (v) => (typeof v === "string" ? v : "")

export function createdId(resultText) {
  const m = /^Task #(\S+) created successfully/.exec(String(resultText ?? "").trim())
  return m ? m[1] : null
}

export function todosOf(events, results, older) {
  let items = []
  let lastNum = 0
  let seen = false
  if (older && older.length) {
    const merged = new Map()
    for (const e of older) if (e && e.kind === "tool-result" && e.id) merged.set(e.id, e)
    for (const [k, v] of results ?? []) merged.set(k, v)
    results = merged
    events = older.concat(events)
  }
  for (const e of events) {
    if (!e || e.kind !== "tool" || !isObj(e.input)) continue
    const res = e.id ? results?.get(e.id) : undefined
    if (res && !res.ok) continue
    const i = e.input
    if (e.name === "TodoWrite" && Array.isArray(i.todos)) {
      seen = true
      items = i.todos
        .filter((t) => isObj(t) && str(t.content))
        .map((t, n) => ({
          id: String(n + 1),
          text: str(t.content),
          activeForm: str(t.activeForm) || undefined,
          status: STATUSES.has(t.status) ? t.status : "pending",
        }))
      lastNum = items.length
    } else if (e.name === "TaskCreate" && str(i.subject)) {
      seen = true
      const id = createdId(res?.text) ?? (str(e.created) || String(lastNum + 1))
      const num = Number(id)
      if (Number.isFinite(num)) lastNum = Math.max(lastNum, num)
      items.push({
        id,
        text: str(i.subject),
        activeForm: str(i.activeForm) || undefined,
        status: "pending",
      })
    } else if (e.name === "TaskUpdate" && str(i.taskId)) {
      const id = String(i.taskId)
      if (i.status === "deleted") {
        items = items.filter((t) => t.id !== id)
        continue
      }
      const t = items.find((x) => x.id === id)
      if (!t) continue
      if (STATUSES.has(i.status)) t.status = i.status
      if (str(i.subject)) t.text = str(i.subject)
      if (str(i.activeForm)) t.activeForm = str(i.activeForm)
    }
  }
  if (!seen || !items.length) return null
  const current = items.find((t) => t.status === "in_progress") ?? null
  return {
    items,
    done: items.filter((t) => t.status === "completed").length,
    total: items.length,
    current,
  }
}
