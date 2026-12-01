const contract = require('./remote-contract')

function handler(o) {
  const failed = (e) => contract.failure(contract.ERRORS.failed, 'The answer could not be made: ' + (e && e.message ? e.message : String(e)))
  return (req) => {
    try {
      const r = contract.respond(o.side, req, contract.hello(o.version, o.fields ? o.fields() : undefined))
      const fn = o.ops && contract.isError(r) && r.error.code === contract.ERRORS.notYet &&
        Object.prototype.hasOwnProperty.call(o.ops, req.op) ? o.ops[req.op] : null
      if (typeof fn !== 'function') return r
      return Promise.resolve().then(() => fn(req)).then((a) => (contract.isAnswer(a) ? JSON.parse(JSON.stringify(a)) : failed(new Error('no answer'))), failed)
    } catch (e) {
      return failed(e)
    }
  }
}

function register(vscode, context, o) {
  const answer = handler(o)
  context.subscriptions.push(vscode.commands.registerCommand(contract.COMMANDS[o.side], (req) => answer(req)))
  return answer
}

module.exports = { handler, register }
