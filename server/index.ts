import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Listed, Thread } from '../shared/types.ts'
import { dispatch, readBody, Refused, sendFile, type Route } from './http.ts'
import { keep, readJson, recall } from './models.ts'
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

const waiting = (k: Known) => readJson<Thread[]>(join(dirname(k.path), '.galley', 'threads.json'), []).filter(t => t.rounds.some(r => r.replies.some(a => a.state === 'waiting'))).length
const list = (): Listed[] => known.map(k => ({ ...k, there: existsSync(k.path), waiting: waiting(k) }))

const routes: Route[] = [
  ['GET', /^\/api\/home$/, () => ({ galley: true, papers: list() })],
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
      return { path, parent: dirname(path) === path ? null : dirname(path), folders: all.filter(folder), drafts: all.filter(n => (/\.zip$/i.test(n) || isPaper(join(path, n))) && !folder(n)) }
    } catch { throw new Refused(400, 'This folder cannot be opened') }
  }],
  // The results folder to suggest for a draft.
  ['GET', /^\/api\/suggest$/, async (_, __, url) => {
    const path = resolve(url.searchParams.get('path') ?? '')
    if (!existsSync(path)) throw new Refused(400, 'This file is not there any more')
    return { context: await repository(statSync(path).isDirectory() ? path : dirname(path)) }
  }],
]

/** Keeps an uploaded zip in ~/Galley. The same zip again gives the same draft; another one with that name gets a number. */
function store(name: string, data: Buffer) {
  const dir = join(homedir(), 'Galley'), stem = basename(name).replace(/\.zip$/i, '').replace(/[^\p{L}\p{N} ._-]/gu, '-').replace(/^\.+/, '') || 'paper'
  mkdirSync(dir, { recursive: true })
  for (let i = 1; ; i++) {
    const path = join(dir, `${stem}${i > 1 ? `-${i}` : ''}.zip`)
    if (!existsSync(path)) { writeFileSync(path, data); return { path } }
    if (readFileSync(path).equals(data)) return { path }
  }
}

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
        const data = await readBody(req, 300e6)
        if (data.toString('latin1', 0, 2) !== 'PK') throw new Refused(400, 'This is not a zip file')
        res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(store(url.searchParams.get('name') ?? '', data))); return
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
  for (const k of known) if (existsSync(k.path) && waiting(k)) void bring(k.path).catch(e => console.error(`${k.name}: ${e.message}`))
}

export { bring }
