'use strict'

const CONTRACT = 1
const MIN_OTHER = 1

const COMMANDS = Object.freeze({
  awaydesk: 'awaydesk.remoteAccess',
  switcher: 'claudeswitcher.remoteAccess',
})

const EXTENSIONS = Object.freeze({
  awaydesk: 'clumsyboss.awaydesk',
  switcher: 'clumsyboss.account-switcher-claude-code',
})

const OPS = Object.freeze({
  awaydesk: Object.freeze(['hello', 'state', 'watch', 'act']),
  switcher: Object.freeze(['hello', 'changed', 'open']),
})

const ACTIONS = Object.freeze(['start', 'connect', 'cancel', 'remove', 'access', 'reset', 'disable', 'dismiss', 'run', 'details'])

const VERDICTS = Object.freeze({ fine: 'fine', updateOther: 'update-other', updateMe: 'update-me', unknown: 'unknown' })

const ERRORS = Object.freeze({ badRequest: 'bad-request', tooOld: 'too-old', notYet: 'not-yet', unknownOp: 'unknown-op', failed: 'failed', busy: 'busy' })

function isPlain(x) {
  return !!x && typeof x === 'object' && !Array.isArray(x)
}

function isContractNumber(n) {
  return Number.isInteger(n) && n >= 1
}

function plain(x) {
  return JSON.parse(JSON.stringify(x))
}

function other(side) {
  if (side === 'awaydesk') return 'switcher'
  if (side === 'switcher') return 'awaydesk'
  throw new TypeError('unknown side: ' + side)
}

function request(op, fields) {
  return plain(Object.assign({}, fields || {}, { v: CONTRACT, op }))
}

function hello(version, fields) {
  return plain(Object.assign({}, fields || {}, { v: CONTRACT, min: MIN_OTHER, version: String(version || '') }))
}

function failure(code, text) {
  return { v: CONTRACT, error: { code: String(code), text: String(text) } }
}

function isAnswer(a) {
  if (!isPlain(a) || !isContractNumber(a.v)) return false
  if (!('error' in a)) return true
  return isPlain(a.error) && typeof a.error.code === 'string' && typeof a.error.text === 'string'
}

function isError(a) {
  return isAnswer(a) && 'error' in a
}

function isHello(a) {
  return isAnswer(a) && !('error' in a) && isContractNumber(a.min) && typeof a.version === 'string'
}

function verdict(mine, theirs) {
  if (!isHello(mine) || !isHello(theirs)) return VERDICTS.unknown
  if (theirs.v < mine.min) return VERDICTS.updateOther
  if (mine.v < theirs.min) return VERDICTS.updateMe
  return VERDICTS.fine
}

function respond(side, req, mine) {
  const ops = OPS[side]
  if (!ops) return failure(ERRORS.failed, 'Unknown side: ' + side + '.')
  if (!isPlain(req) || typeof req.op !== 'string' || !req.op) return failure(ERRORS.badRequest, 'A request is an object with an op.')
  if (req.op === 'hello') return plain(mine)
  if (!isContractNumber(req.v)) return failure(ERRORS.badRequest, 'A request carries its contract version as v.')
  if (req.v < MIN_OTHER) return failure(ERRORS.tooOld, 'This side needs contract ' + MIN_OTHER + ' or later; the request has ' + req.v + '.')
  if (ops.includes(req.op)) return failure(ERRORS.notYet, 'This version answers hello only; ' + req.op + ' is not there yet.')
  return failure(ERRORS.unknownOp, 'There is no op called ' + req.op + '.')
}

function isNotFound(err) {
  const text = err && typeof err === 'object' ? err.message : err
  return /not found/i.test(String(text || ''))
}

module.exports = {
  CONTRACT,
  MIN_OTHER,
  COMMANDS,
  EXTENSIONS,
  OPS,
  ACTIONS,
  VERDICTS,
  ERRORS,
  other,
  request,
  hello,
  failure,
  isAnswer,
  isError,
  isHello,
  verdict,
  respond,
  isNotFound,
}
