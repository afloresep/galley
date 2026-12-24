import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { ARCHIVE, inside, openArchive, spill } from './archive.ts'
import { readMacros, scan } from '../shared/latex.ts'
import type { Build, Cite, Context, Heading, Project, Version } from '../shared/types.ts'

export const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16)

type Ran = { code: number; out: string }
export const run = (cmd: string, args: string[], opts: { cwd?: string; env?: NodeJS.ProcessEnv; timeout?: number } = {}) =>
  new Promise<Ran>(done => {
    execFile(cmd, args, { cwd: opts.cwd, env: opts.env ?? process.env, timeout: opts.timeout ?? 120_000, maxBuffer: 64e6 }, (err, stdout, stderr) =>
      done({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: stdout + (err && !stdout ? stderr || err.message : '') }))
  })

/** Follows \input and \include from the main file, in reading order. */
function inputs(dir: string, file: string, seen: string[] = []): string[] {
  if (seen.includes(file) || !existsSync(join(dir, file))) return seen
  seen.push(file)
  const text = readFileSync(join(dir, file), 'utf8').replace(/(^|[^\\])%.*/g, '$1')
  for (const m of text.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
    const name = m[1].trim(), path = extname(name) ? name : name + '.tex'
    if (path.endsWith('.tex') && inside(dir, join(dir, path))) inputs(dir, path, seen)
  }
  return seen
}

/** The git repository around a folder, which is where the results behind a paper usually are. */
export async function repository(dir: string): Promise<string | null> {
  const git = await run('git', ['rev-parse', '--show-toplevel'], { cwd: dir })
  return git.code === 0 ? git.out.trim() : null
}

/** Unpacks an archive into a folder of the same name beside it. A folder that is already there holds earlier work, so it is opened as it is. */
export function unpack(zip: string): string {
  const dir = zip.replace(ARCHIVE, '')
  if (!existsSync(dir)) { const files = openArchive(readFileSync(zip)); if (!files) throw new Error('This archive cannot be opened.'); spill(files, dir) }
  // Some zips hold the paper in a single folder.
  const seen = readdirSync(dir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'))
  return seen.length === 1 && seen[0].isDirectory() ? join(dir, seen[0].name) : dir
}

export const isPaper = (path: string) => { try { return path.endsWith('.tex') && /^[^%\n]*\\documentclass/m.test(readFileSync(path, 'utf8')) } catch { return false } }

/** The papers in a folder, the likeliest first: the usual names, then the one that brings in most text. */
export function mains(dir: string): string[] {
  const weight = (f: string) => inputs(dir, f).reduce((n, x) => n + statSync(join(dir, x)).size, 0), usual = ['main.tex', 'ms.tex', 'paper.tex', 'manuscript.tex']
  const rank = (f: string) => { const i = usual.indexOf(f.toLowerCase()); return i < 0 ? 9 : i }
  return readdirSync(dir).filter(f => isPaper(join(dir, f))).sort((a, b) => rank(a) - rank(b) || weight(b) - weight(a))
}

export async function openProject(target: string, context?: string): Promise<Project> {
  let full = realpathSync(resolve(target))
  if (ARCHIVE.test(full)) full = unpack(full)
  const folder = statSync(full).isDirectory()
  const dir = folder ? full : dirname(full)
  let main = folder ? '' : basename(full)
  if (folder) {
    main = mains(dir)[0]
    if (!main) throw new Error(`No .tex file with \\documentclass in ${dir}`)
  } else if (!main.endsWith('.tex')) throw new Error('Galley opens LaTeX for now: pass a .tex file, its folder or an archive of it. Other files can be added on the start page.')
  const ctx = context ? realpathSync(resolve(context)) : (await repository(dir)) ?? dir
  const store = join(dir, '.galley')
  mkdirSync(store, { recursive: true })
  writeFileSync(join(store, '.gitignore'), '*\n')
  return { name: basename(dir) === 'paper' ? basename(dirname(dir)) : basename(dir), dir, context: ctx, main, files: inputs(dir, main) }
}

export const paperId = (p: Project) => hash(join(p.dir, p.main))
export const cacheDir = (p: Project) => {
  const d = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'galley', paperId(p))
  mkdirSync(d, { recursive: true })
  return d
}

export function readSource(p: Project, file: string) {
  if (!p.files.includes(file)) throw new Error('Not a file of this paper')
  const raw = readFileSync(join(p.dir, file), 'utf8')
  return { text: raw.replace(/\r\n/g, '\n'), crlf: raw.includes('\r\n') }
}

export function writeSource(p: Project, file: string, text: string) {
  const { crlf } = readSource(p, file)
  const path = realpathSync(join(p.dir, file)), tmp = path + '.galley-tmp'
  writeFileSync(tmp, crlf ? text.replace(/\n/g, '\r\n') : text, { mode: statSync(path).mode })
  renameSync(tmp, path)
}

// ---------- what the source refers to ----------

function bibliography(p: Project, sources: string[]): Record<string, Cite> {
  const out: Record<string, Cite> = {}
  const names = new Set<string>()
  // An arXiv archive often has only the finished list, as a .bbl file or in the text itself.
  const main = join(p.dir, p.main.replace(/\.tex$/, '.bbl')), lists = [...sources, existsSync(main) ? readFileSync(main, 'utf8') : '']
  let n = 0
  for (const s of lists) for (const m of s.replace(/(^|[^\\])%.*/g, '$1').matchAll(/\\bibitem\s*(?:\[((?:[^[\]{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\])?\s*\{([^}]+)\}\s*([\s\S]*?)(?=\\bibitem|\\end\{thebibliography\}|$)/g)) {
    n++
    const plain = (t: string) => t.replace(/\\(?:newblock|em|it|bf|sc|emph|textit|textbf|url|href|natexlab|penalty\d*)\b/g, '').replace(/[{}]/g, '').replace(/~/g, ' ').replace(/\s+/g, ' ').trim()
    const by = /^([\s\S]*?)\((\d{4}\w?|[^)]*)\)/.exec(plain(m[1] ?? ''))
    out[m[2].trim()] = by ? { author: by[1].trim(), year: by[2], title: plain(m[3]).slice(0, 300) } : { author: plain(m[1] ?? '') || `[${n}]`, year: '', title: plain(m[3]).slice(0, 300) }
  }
  for (const s of sources) for (const m of s.matchAll(/\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\{([^}]+)\}/g))
    for (const n of m[1].split(',')) names.add(n.trim().replace(/\.bib$/, '') + '.bib')
  for (const n of names) {
    const path = join(p.dir, n)
    if (!existsSync(path)) continue
    for (const entry of readFileSync(path, 'utf8').split(/^\s*@/m).slice(1)) {
      const key = /^\w+\s*\{\s*([^,\s]+)/.exec(entry)?.[1]
      if (!key) continue
      const field = (f: string) => {
        const m = new RegExp(`[,\\s]${f}\\s*=\\s*`, 'i').exec(entry)
        if (!m) return ''
        const s = entry.slice(m.index + m[0].length)
        if (s[0] === '{') { let d = 0; for (let i = 0; i < s.length; i++) { if (s[i] === '{') d++; if (s[i] === '}' && --d === 0) return s.slice(1, i).replace(/[{}]/g, '').replace(/\s+/g, ' ') } }
        return /^"?([^",\n]*)/.exec(s)?.[1].trim() ?? ''
      }
      const who = field('author').split(/\s+and\s+/).filter(Boolean).map(a => (a.includes(',') ? a.split(',')[0] : a.split(' ').at(-1)!).trim())
      const author = who.length > 2 || who.includes('others') ? `${who[0]} et al.` : who.join(' and ')
      out[key] = { author: author || key, year: field('year') || field('date').slice(0, 4), title: field('title') }
    }
  }
  return out
}

export function readContext(p: Project): Context {
  const sources = p.files.map(f => readSource(p, f).text)
  const refs: Record<string, string> = {}
  const base = p.main.replace(/\.tex$/, '.aux')
  for (const d of [p.dir, cacheDir(p)]) {
    if (!existsSync(join(d, base))) continue
    const aux = [base, ...p.files.map(f => f.replace(/\.tex$/, '.aux'))].filter((f, i, a) => a.indexOf(f) === i && existsSync(join(d, f)))
    for (const f of aux) for (const m of readFileSync(join(d, f), 'utf8').matchAll(/\\newlabel\{([^}]+)\}\{\{([^{}]*)\}/g)) refs[m[1]] = m[2]
  }
  return { macros: Object.assign({}, ...sources.map(readMacros)), cites: bibliography(p, sources), refs }
}

export function outline(p: Project, ctx: Context): Heading[] {
  // Reading order: an included file's headings go where the file is included.
  const out: Heading[] = [], seen = new Set<string>()
  let letters = false, from = Infinity // index of the first heading after \appendix
  const visit = (file: string) => {
    if (seen.has(file) || !p.files.includes(file)) return
    seen.add(file)
    const { text } = readSource(p, file)
    const at = [...text.matchAll(/^[^%\n]*?\\(?:input|include|subfile)\s*\{([^}]+)\}/gm)].map(m => ({ from: m.index, name: extname(m[1].trim()) ? m[1].trim() : m[1].trim() + '.tex' }))
    const appendix = [...text.matchAll(/^[^%\n]*?\\appendix\b/gm)].map(m => ({ from: m.index, appendix: true }))
    for (const h of [...scan(text, ctx).heads, ...at, ...appendix].sort((a, b) => a.from - b.from))
      if ('name' in h) visit(h.name); else if ('appendix' in h) from = Math.min(from, out.length); else out.push({ ...h, file })
  }
  visit(p.main)
  // Each file was numbered on its own, so number the whole paper again.
  let n = [0, 0, 0]
  for (const [i, h] of out.entries()) {
    if (i >= from && !letters) { letters = true; n = [0, 0, 0] }
    if (!h.number) continue
    n[h.level - 1]++; n = n.map((x, i) => (i >= h.level ? 0 : x))
    h.number = [letters ? String.fromCharCode(64 + n[0]) : n[0], ...n.slice(1, h.level)].join('.')
  }
  return out
}

// ---------- history: a private git repository, separate from the user's own ----------

const gitDir = (p: Project) => join(p.dir, '.galley', 'history')
async function git(p: Project, ...args: string[]) {
  const env = { ...process.env, GIT_DIR: gitDir(p), GIT_WORK_TREE: p.dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }
  delete (env as NodeJS.ProcessEnv).GIT_INDEX_FILE
  return run('git', ['-c', 'user.name=Galley', '-c', 'user.email=galley@localhost', '-c', 'core.autocrlf=false', ...args], { cwd: p.dir, env })
}

let queue: Promise<unknown> = Promise.resolve()
export function snapshot(p: Project, label: string): Promise<void> {
  const job = queue.then(async () => {
    if (!existsSync(join(gitDir(p), 'HEAD'))) { mkdirSync(gitDir(p), { recursive: true }); await git(p, 'init', '-q') }
    const bibs = readdirSync(p.dir).filter(f => f.endsWith('.bib'))
    await git(p, 'add', '-f', '--', ...p.files, ...bibs)
    if ((await git(p, 'diff', '--cached', '--quiet')).code === 0) return
    const done = await git(p, 'commit', '-q', '-m', label)
    if (done.code) throw new Error('Could not save a version: ' + done.out)
  })
  queue = job.catch(e => console.error(String(e)))
  return job
}

export async function versions(p: Project): Promise<Version[]> {
  const r = await git(p, 'log', '--format=%H%x09%ct%x09%s')
  if (r.code) return []
  return r.out.trim().split('\n').filter(Boolean).map(l => { const [rev, at, ...label] = l.split('\t'); return { rev, at: +at * 1000, label: label.join('\t') } })
}

export const isRev = (s: string) => /^[0-9a-f]{40}$/.test(s)
export async function versionText(p: Project, rev: string, file: string): Promise<string | null> {
  if (!isRev(rev) || !p.files.includes(file)) throw new Error('No such version')
  const r = await git(p, 'show', `${rev}:${file}`)
  return r.code ? null : r.out.replace(/\r\n/g, '\n')
}

// ---------- PDF ----------

const root = (p: Project) => join(cacheDir(p), p.main.replace(/\.tex$/, ''))
export const pdfPath = (p: Project) => root(p) + '.pdf'

export async function build(p: Project): Promise<Build> {
  const out = cacheDir(p)
  for (const f of p.files) mkdirSync(join(out, dirname(f)), { recursive: true })
  const latex = () => run('pdflatex', ['-interaction=nonstopmode', '-file-line-error', '-synctex=1', '-no-shell-escape', `-output-directory=${out}`, p.main], { cwd: p.dir, env: { ...process.env, max_print_line: '1000' } })
  const auxPath = root(p) + '.aux'
  const aux = () => (existsSync(auxPath) ? readFileSync(auxPath, 'utf8') : '')
  const cites = (a: string) => a.split('\n').filter(l => /\\(citation|bibdata|bibstyle)/.test(l)).join()
  const before = aux()
  let log = await latex()
  // The finished list of an arXiv archive, when its .bib did not come along.
  const bbl = join(p.dir, p.main.replace(/\.tex$/, '.bbl')), bib = /\\bibdata\{([^}]*)\}/.exec(aux())?.[1].split(',') ?? [], ready = existsSync(bbl) && !bib.some(b => existsSync(join(p.dir, b.replace(/\.bib$/, '') + '.bib')))
  if (ready) { const own = readFileSync(bbl); if (!existsSync(root(p) + '.bbl') || !readFileSync(root(p) + '.bbl').equals(own)) { writeFileSync(root(p) + '.bbl', own); log = await latex() } }
  else if (/\\bibdata/.test(aux()) && (cites(before) !== cites(aux()) || !existsSync(root(p) + '.bbl'))) {
    const path = `${p.dir}:`
    await run('bibtex', [basename(root(p))], { cwd: out, env: { ...process.env, BIBINPUTS: path, BSTINPUTS: path } })
    log = await latex()
  }
  for (let i = 0; i < 3 && /Rerun to get|There were undefined references|Label\(s\) may have changed/.test(log.out) && (i === 0 || /Rerun/.test(log.out)); i++) log = await latex()
  const errors = [...log.out.matchAll(/^(?:\.\/)?([^\n:]+\.\w+):(\d+): (.+)$/gm)].map(m => ({ file: m[1], line: +m[2], text: m[3] })).slice(0, 20)
  const pdf = existsSync(pdfPath(p))
  if (!pdf && !errors.length) errors.push({ file: p.main, line: 0, text: log.out.trim().split('\n').at(-1) ?? 'pdflatex failed' })
  return { ok: log.code === 0 && pdf, at: Date.now(), errors, pdf }
}

export async function toPdf(p: Project, file: string, line: number) {
  const r = await run('synctex', ['view', '-i', `${line}:0:${join(p.dir, file)}`, '-o', pdfPath(p)])
  const n = (k: string) => +(new RegExp(`^${k}:([\\d.-]+)`, 'm').exec(r.out)?.[1] ?? NaN)
  return Number.isNaN(n('Page')) ? null : { page: n('Page'), x: n('h'), y: n('v') - n('H'), w: n('W'), h: n('H') }
}

export async function fromPdf(p: Project, page: number, x: number, y: number) {
  const r = await run('synctex', ['edit', '-o', `${page}:${x}:${y}:${pdfPath(p)}`])
  const input = /^Input:(.+)$/m.exec(r.out)?.[1], line = +(/^Line:(\d+)/m.exec(r.out)?.[1] ?? 0)
  const file = input && relative(p.dir, resolve(p.dir, input))
  return file && p.files.includes(file) ? { file, line } : null
}

const TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' }
export async function figure(p: Project, name: string): Promise<{ path: string; type: string } | null> {
  const path = ['', '.pdf', '.png', '.jpg', '.jpeg'].map(x => join(p.dir, name + x)).find(f => existsSync(f) && statSync(f).isFile())
  if (!path || ![p.dir, p.context].some(d => inside(d, path))) return null
  const type = TYPES[extname(path).toLowerCase()]
  if (type) return { path, type }
  if (extname(path).toLowerCase() !== '.pdf') return null
  const stem = join(cacheDir(p), 'fig-' + hash(path + statSync(path).mtimeMs))
  if (!existsSync(stem + '.png')) await run('pdftocairo', ['-png', '-singlefile', '-r', '160', path, stem])
  return existsSync(stem + '.png') ? { path: stem + '.png', type: 'image/png' } : null
}

/** Files that may hold the numbers in the paper, shallow ones first, so a model knows where to look. */
export function dataFiles(p: Project, limit = 160): string[] {
  const out: string[] = []
  let level = [p.context], seen = 0
  while (level.length && out.length < limit && seen < 4000) {
    const next: string[] = []
    for (const d of level) {
      let entries
      try { entries = readdirSync(d, { withFileTypes: true }) } catch { continue }
      for (const e of entries) {
        if (++seen > 4000 || e.name.startsWith('.') || /^(node_modules|__pycache__|venv|dist|build)$/.test(e.name)) continue
        const path = join(d, e.name)
        if (e.isDirectory()) next.push(path)
        else if (/\.(json|jsonl|csv|tsv|md|txt|yaml|yml|toml)$/.test(e.name)) out.push(relative(p.context, path))
      }
    }
    level = next
  }
  return out.slice(0, limit)
}
