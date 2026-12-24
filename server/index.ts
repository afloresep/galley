import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Job, Listed, Thread } from '../shared/types.ts'
import { dispatch, readBody, Refused, sendFile, type Route } from './http.ts'
import { bringIn, jobOf, READS, startRebuild, stopJob } from './convert.ts'
import { keep, models, modelsReady, online, readJson, recall } from './models.ts'
import { openPaper, type Paper } from './paper.ts'
import { isPaper, openProject, paperId, repository } from './project.ts'

type Known = { id: string; name: string; path: string; context: string; at: number }

const open = new Map<string, Promise<Paper>>()
let known = recall<Known[]>('papers.json', [])

/** Opens a draft, or returns it if it is open already. Without a results folder, the last one used is kept; null means only the draft. */
async function bring(target: string, context?: string | null) {
  const project = await openProject(target, context ?? undefined), id = paperId(project), before = known.find(k => k.id === id)
  if (context === null) project.context = project.dir
  else if (!context && before && existsSync(before.context)) project.context = before.context
  if (!open.has(id)) open.set(id, openPaper(project).catch(e => { open.delete(id); throw e }))
  const paper = await open.get(id)!
  paper.project.context = project.context
  known = [{ id, name: project.name, path: join(project.dir, project.main), context: project.context, at: Date.now() }, ...known.filter(k => k.id !== id)]
  keep('papers.json', known)
  return { id, name: project.name, context: project.context }
}

const threads = (k: Known) => readJson<Thread[]>(join(dirname(k.path), '.galley', 'threads.json'), [])
const waiting = (all: Thread[]) => all.filter(t => t.rounds.some(r => r.replies.some(a => a.state === 'waiting'))).length
const list = (): Listed[] => known.map(k => { const all = threads(k); return { ...k, there: existsSync(k.path), waiting: waiting(all), open: all.filter(t => !t.whole && (t.status === 'open' || t.status === 'draft')).length } })

const handed = (name: string, data: Buffer) => bringIn(name, data).catch(e => { throw new Refused(400, (e as Error).message) })
const view = ({ id, state, done, total, note, path }: Job): Job => ({ id, state, done, total, note, path })

const routes: Route[] = [
  ['GET', /^\/api\/home$/, () => ({ galley: true, papers: list(), models })],
  // Which providers can be reached now, to choose how a PDF is rebuilt.
  ['GET', /^\/api\/online$/, async () => { await Promise.race([modelsReady, new Promise(r => setTimeout(r, 4000))]); const up = await Promise.all([...new Set(models.map(m => m.provider))].map(async p => [p, await online(p)] as const)); return { models, up: up.filter(u => u[1]).map(u => u[0]) } }],
  // A file from this computer that has to become LaTeX first.
  ['POST', /^\/api\/import$/, async (_, b) => { const path = resolve(String(b.path)); if (!existsSync(path)) throw new Refused(400, 'This file is not there any more'); return handed(basename(path), readFileSync(path)) }],
  ['POST', /^\/api\/rebuild$/, (_, b) => { try { return view(startRebuild(String(b.path), b.pick ?? null)) } catch (e) { throw new Refused(400, (e as Error).message) } }],
  ['GET', /^\/api\/rebuild\/([\w-]+)$/, m => { const j = jobOf(m[1]); if (!j) throw new Refused(404, 'Galley was closed before this finished. Add the PDF again.'); return view(j) }],
  ['DELETE', /^\/api\/rebuild\/([\w-]+)$/, m => { stopJob(m[1]); return {} }],
  ['POST', /^\/api\/open$/, async (_, b) => {
    try { return await bring(String(b.path), b.context === null ? null : b.context ? String(b.context) : undefined) } catch (e) { throw new Refused(400, (e as Error).message) }
  }],
  ['DELETE', /^\/api\/papers\/(\w+)$/, m => { known = known.filter(k => k.id !== m[1]); keep('papers.json', known); return list() }],
  ['GET', /^\/api\/browse$/, (_, __, url) => {
    let path = resolve(url.searchParams.get('path') || homedir())
    try {
      if (!statSync(path).isDirectory()) path = dirname(path)
      const all = readdirSync(path).filter(n => !n.startsWith('.') && n !== 'node_modules').sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      const folder = (n: string) => { try { return statSync(join(path, n)).isDirectory() } catch { return false } }
      return { path, parent: dirname(path) === path ? null : dirname(path), folders: all.filter(folder), drafts: all.filter(n => (READS.includes(extname(n).slice(1).toLowerCase()) && !/\.(tex|txt|html?|gz)$/i.test(n) || /\.tar\.gz$/i.test(n) || isPaper(join(path, n))) && !folder(n)) }
    } catch { throw new Refused(400, 'This folder cannot be opened') }
  }],
  // The results folder to suggest for a draft.
  ['GET', /^\/api\/suggest$/, async (_, __, url) => {
    const path = resolve(url.searchParams.get('path') ?? '')
    if (!existsSync(path)) throw new Refused(400, 'This file is not there any more')
    return { context: await repository(statSync(path).isDirectory() ? path : dirname(path)) }
  }],
]

const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.otf': 'font/otf', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.svg': 'image/svg+xml' }
const dist = join(import.meta.dirname, '../dist')

export async function serve(port: number) {
  if (!existsSync(join(dist, 'index.html'))) throw new Error('Galley is not built yet. Run: npm run build')
  const server = createServer(async (req, res) => {
    try {
      // Only pages served from this machine may talk to it, since it can change the paper and spend quota.
      const local = (h = '') => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h), origin = req.headers.origin
      if (!local(req.headers.host) || (origin && !local(origin.replace(/^http:\/\//, '')))) throw new Refused(403, 'Open Galley through localhost')
      const url = new URL(req.url ?? '/', 'http://localhost')
      const at = /^\/p\/(\w+)(\/.*)?$/.exec(url.pathname), path = at ? at[2] ?? '' : url.pathname
      if (req.headers['sec-fetch-site'] === 'cross-site' && path.startsWith('/api/')) throw new Refused(403, 'Open Galley through localhost')
      if (at && !path) { res.writeHead(302, { location: url.pathname + '/' }); res.end(); return }
      if (at && path.startsWith('/api/')) {
        const k = known.find(x => x.id === at[1])
        if (!open.has(at[1])) { if (!k || !existsSync(k.path)) throw new Refused(404, 'This paper is not on this computer any more'); await bring(k.path) }
        if (await dispatch((await open.get(at[1])!).routes, path, req, res, url)) return
      } else if (path === '/api/upload' && req.method === 'POST') {
        const got = await handed(url.searchParams.get('name') ?? 'paper', await readBody(req, 300e6))
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(got)); return
      } else if (await dispatch(routes, path, req, res, url)) return
      if (req.method !== 'GET' || path.startsWith('/api/')) throw new Refused(404, 'Not found')
      const asset = join(dist, decodeURIComponent(path))
      const found = asset.startsWith(dist) && existsSync(asset) && statSync(asset).isFile() ? asset : join(dist, 'index.html')
      sendFile(res, found, TYPES[extname(found)] ?? 'application/octet-stream')
    } catch (e) {
      const r = e instanceof Refused ? e : null
      if (res.headersSent) { res.end(); return }
      res.writeHead(r?.status ?? 500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: (e as Error).message, ...r?.body }))
      if (!r) console.error(e)
    }
  })
  const close = async () => { for (const p of await Promise.allSettled(open.values())) if (p.status === 'fulfilled') p.value.flush(); process.exit(0) }
  process.on('SIGINT', close).on('SIGTERM', close)
  await new Promise<void>((ok, no) => { server.on('error', no); server.listen(port, '127.0.0.1', ok) })
  // Papers with comments that still have to go out.
  for (const k of known) if (existsSync(k.path) && waiting(threads(k))) void bring(k.path).catch(e => console.error(`${k.name}: ${e.message}`))
}

export { bring }
