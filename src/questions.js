const MAX_QUESTIONS = 4
const MAX_OPTIONS = 4
const MAX_PREVIEW = 8000

const clip = (s, n) => { const t = String(s == null ? '' : s); return t.length > n ? t.slice(0, n - 1) + '…' : t }
const has = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k)

function isForm(name, input) {
  return name === 'AskUserQuestion' && !!input && Array.isArray(input.questions) && input.questions.length > 0
}

const asked = (input) => input.questions.slice(0, MAX_QUESTIONS).filter((q) => q && typeof q.question === 'string')

function forPhone(input) {
  return input.questions.slice(0, MAX_QUESTIONS).map((q) => ({
    question: clip(q && q.question, 500),
    header: clip(q && q.header, 30),
    multiSelect: !!(q && q.multiSelect),
    options: (Array.isArray(q && q.options) ? q.options : []).slice(0, MAX_OPTIONS).map((o) => {
      const v = { label: clip(o && o.label, 120), description: clip(o && o.description, 300) }
      if (o && typeof o.preview === 'string' && o.preview.trim()) v.preview = clip(o.preview, MAX_PREVIEW)
      return v
    }),
  }))
}

function cleanAnswers(input, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null
  const out = {}
  for (const q of asked(input)) {
    if (!has(answers, q.question)) continue
    const v = answers[q.question]
    if (typeof v === 'string' && v.trim()) out[q.question] = clip(v.trim(), 2000)
    else if (Array.isArray(v)) {
      const list = v.filter((x) => typeof x === 'string' && x.trim()).map((x) => clip(x.trim(), 500)).slice(0, 10)
      if (list.length) out[q.question] = list.join(', ')
    }
  }
  return Object.keys(out).length ? out : null
}

function annotationsFor(input, answers, notes) {
  const out = {}
  for (const q of asked(input)) {
    if (!answers || !has(answers, q.question)) continue
    const a = {}
    const n = has(notes, q.question) && typeof notes[q.question] === 'string' ? notes[q.question].trim() : ''
    if (n) a.notes = clip(n, 2000)
    const picked = (Array.isArray(q.options) ? q.options : []).find((o) => o && o.label === answers[q.question])
    if (picked && typeof picked.preview === 'string' && picked.preview.trim()) a.preview = picked.preview
    if (Object.keys(a).length) out[q.question] = a
  }
  return Object.keys(out).length ? out : null
}

function notesOf(annotations) {
  const out = {}
  for (const [k, v] of Object.entries(annotations || {})) if (v && v.notes) out[k] = v.notes
  return Object.keys(out).length ? out : null
}

function allowWith(input, answers, annotations) {
  return { behavior: 'allow', updatedInput: Object.assign({}, input, { answers }, annotations ? { annotations } : {}) }
}

function answer(input, answers, notes) {
  const clean = cleanAnswers(input, answers)
  if (!clean) return null
  const ann = annotationsFor(input, clean, notes)
  return { decision: allowWith(input, clean, ann), shown: Object.assign({ answers: clean }, notesOf(ann) ? { notes: notesOf(ann) } : {}) }
}

module.exports = { isForm, forPhone, cleanAnswers, annotationsFor, notesOf, allowWith, answer }
