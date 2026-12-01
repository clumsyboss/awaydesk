const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Za-z0-9]|\r(?!\n)/g

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI, "")
}

export function readLines(text) {
  const raw = String(text ?? "").split("\n")
  const numbers = []
  const code = []
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i]
    const m = /^\s*(\d+)(?:→|\t)(.*)$/.exec(line)
    if (m) {
      numbers.push(Number(m[1]))
      code.push(m[2])
      continue
    }
    if (line.startsWith("<system-reminder>")) break
    if (i === raw.length - 1 && line === "") break
    if (line.trim() === "" && raw.slice(i).some((l) => l.startsWith("<system-reminder>"))) continue
    return null
  }
  return numbers.length ? { numbers, code: code.join("\n") } : null
}

const LANGUAGES = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "typescript",
  json: "json", jsonc: "json", css: "css", scss: "css",
  html: "xml", htm: "xml", xml: "xml", svg: "xml", vue: "xml",
  md: "markdown", markdown: "markdown", py: "python", sh: "bash", bash: "bash", zsh: "bash",
  ps1: "powershell", psm1: "powershell", cs: "csharp", yml: "yaml", yaml: "yaml", sql: "sql",
  diff: "diff", patch: "diff", ini: "ini", toml: "ini",
}

export function langOf(path) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(path ?? ""))
  return m ? (LANGUAGES[m[1].toLowerCase()] ?? null) : null
}

export function langName(name) {
  const n = String(name ?? "").trim().toLowerCase()
  if (!n) return null
  if (Object.values(LANGUAGES).includes(n)) return n
  if (n === "powershell" || n === "pwsh") return "powershell"
  if (n === "shell" || n === "console" || n === "terminal") return "bash"
  if (n === "javascript") return "javascript"
  if (n === "typescript") return "typescript"
  if (n === "python") return "python"
  if (n === "c#") return "csharp"
  return LANGUAGES[n] ?? null
}

export function baseName(path) {
  const parts = String(path ?? "").split(/[\\/]/).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : String(path ?? "")
}

export function countLines(text) {
  const s = String(text ?? "")
  if (!s) return 0
  const n = s.split("\n").length
  return s.endsWith("\n") ? n - 1 : n
}

export function firstLines(text, max) {
  const lines = String(text ?? "").split("\n")
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop()
  if (lines.length <= max) return { text: lines.join("\n"), hidden: 0 }
  return { text: lines.slice(0, max).join("\n"), hidden: lines.length - max }
}

export function sliceLines(text, max) {
  const lines = String(text ?? "").split("\n")
  const slices = []
  let at = 0
  while (at < lines.length) {
    let size = 0
    let to = at
    while (to < lines.length && (to === at || size + lines[to].length + 1 <= max)) size += lines[to++].length + 1
    slices.push(lines.slice(at, to).join("\n"))
    at = to
  }
  return slices
}
