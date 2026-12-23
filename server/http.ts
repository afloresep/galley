import { createReadStream, existsSync, statSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'

export class Refused extends Error { status: number; body: object; constructor(status: number, message: string, body = {}) { super(message); this.status = status; this.body = body } }

export type Body = Record<string, any>
export type Route = [method: string, path: RegExp, go: (m: RegExpExecArray, body: Body, url: URL, res: ServerResponse) => unknown]

export const sendFile = (res: ServerResponse, path: string, type: string) => {
  if (!existsSync(path)) throw new Refused(404, 'Not found')
  res.writeHead(200, { 'content-type': type, 'content-length': statSync(path).size, 'cache-control': 'no-cache' }); createReadStream(path).pipe(res)
}

export const readBody = (req: IncomingMessage, limit = 20e6) => new Promise<Buffer>((ok, no) => {
  const parts: Buffer[] = []; let n = 0
  req.on('data', (d: Buffer) => { n += d.length; if (n > limit) { no(new Refused(413, 'Too large')); req.destroy() } else parts.push(d) })
  req.on('end', () => ok(Buffer.concat(parts))).on('error', no)
})

/** Runs the first route that matches. Returns false when none does. */
export async function dispatch(routes: Route[], path: string, req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
  for (const [method, pattern, go] of routes) {
    const m = pattern.exec(path)
    if (!m || method !== req.method) continue
    let body: Body = {}
    if (method !== 'GET') { const raw = await readBody(req); try { if (raw.length) body = JSON.parse(raw.toString('utf8')) } catch { throw new Refused(400, 'Bad request') } }
    const out = await go(m, body, url, res)
    if (!res.headersSent) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(out ?? null)) }
    return true
  }
  return false
}
