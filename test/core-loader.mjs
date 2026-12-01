import { register } from 'node:module'

register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('.') && !/\\.[a-z]+$/.test(spec)) {
    for (const ext of ['.ts', '.js']) {
      try { return await next(spec + ext, ctx) } catch { /* not this one */ }
    }
  }
  return next(spec, ctx)
}
`))
