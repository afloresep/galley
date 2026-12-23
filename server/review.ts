import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import { place } from '../shared/edits.ts'
import type { Comments, Context, Project, Review, Thread } from '../shared/types.ts'
import { Refused } from './http.ts'
import { figure, paperId, readSource } from './project.ts'

/**
 * A review copy is one HTML file with the whole paper, for someone who does not have Galley. They comment in
 * their browser and send back a small file, which is read here.
 */

/** Blanks LaTeX comments, which can hold private notes. The length stays the same, so places still match. */
export function mask(src: string): string {
  let out = ''
  for (let i = 0; i < src.length; i++) {
    if (src[i] === '\\') { out += src.slice(i, i + 2); i++; continue }
    if (src[i] !== '%') { out += src[i]; continue }
    const end = src.indexOf('\n', i), n = (end < 0 ? src.length : end) - i
    out += '%' + ' '.repeat(n - 1); i += n - 1
  }
  return out
}

/** Joins the files of a paper in reading order and remembers where each piece came from. */
export function flatten(p: Project): Pick<Review, 'text' | 'parts'> {
  let text = ''
  const parts: Review['parts'] = []
  const add = (file: string, above: string[]) => {
    const src = mask(readSource(p, file).text)
    let at = 0
    const push = (to: number) => { if (to > at) { parts.push({ at: text.length, file, from: at, length: to - at }); text += src.slice(at, to) } }
    for (const m of src.matchAll(/\\(?:input|include|subfile)\s*\{([^}]+)\}/g)) {
      const name = m[1].trim(), inner = extname(name) ? name : name + '.tex'
      if (!p.files.includes(inner) || inner === file || above.includes(inner)) continue
      push(m.index); add(inner, [...above, file]); at = m.index + m[0].length
    }
    push(src.length)
  }
  add(p.main, [])
  return { text, parts }
}

export async function reviewCopy(p: Project, ctx: Context): Promise<string> {
  const dir = join(import.meta.dirname, '../dist/review'), flat = flatten(p), figures: Record<string, string> = {}
  if (!existsSync(join(dir, 'review.js'))) throw new Error('Galley is not built yet. Run: npm run build')
  for (const m of flat.text.matchAll(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)) {
    const f = figures[m[1]] ? null : await figure(p, m[1])
    if (f) figures[m[1]] = `data:${f.type};base64,${readFileSync(f.path).toString('base64')}`
  }
  const data: Review = { id: paperId(p), name: p.name, at: Date.now(), ...flat, ctx: { ...ctx, figures } }
  const css = readFileSync(join(dir, 'review.css'), 'utf8').replace(/<\/style/gi, '<\\/style'), js = readFileSync(join(dir, 'review.js'), 'utf8').replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--')
  const title = `${p.name}, review copy`.replace(/&/g, '&amp;').replace(/</g, '&lt;')
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><style>${css}</style></head>\n<body><div id="root"></div><script type="application/json" id="paper">${JSON.stringify(data).replace(/</g, '\\u003c')}</script><script type="module">${js}</script></body></html>\n`
}

/** Turns a collaborator's file into threads, each on its passage as the paper reads now. */
export function readComments(p: Project, b: unknown, known: Map<string, Thread>) {
  const file = b as Partial<Comments> | null
  if (file?.galley !== 'comments' || !Array.isArray(file.comments)) throw new Refused(400, 'This is not a comments file from a review copy')
  const by = String(file.by ?? '').trim().slice(0, 80) || 'Collaborator', threads: Thread[] = []
  let old = 0, lost = 0
  for (const c of file.comments.slice(0, 2000)) {
    const id = /^[\w-]{8,64}$/.test(String(c?.id)) ? String(c.id) : randomUUID(), ask = String(c?.text ?? '').trim(), quote = String(c?.quote ?? '')
    if (!ask || !quote) continue
    const before = known.get(id)
    // The same file again, or a newer one from the same person: only comments not dealt with yet are updated.
    if (before) { old++; const r = before.rounds[0]; if (before.status === 'open' && before.rounds.length === 1 && !r.replies.length && r.ask !== ask) { r.ask = ask; threads.push(before) } continue }
    const from = Math.max(0, Number(c.from) || 0)
    // Files may have been split or renamed since, so look in the others too.
    const files = [...p.files].sort((a, z) => +(z === c.file) - +(a === c.file))
    let at: { file: string; from: number; to: number; quote: string } | null = null
    for (const f of files) { const { text } = readSource(p, f), hit = place(mask(text), { old: quote, new: '' }, from); if (hit) { at = { file: f, from: hit.from, to: hit.to, quote: text.slice(hit.from, hit.to) }; break } }
    if (!at) { lost++; const n = Math.min(from, readSource(p, files[0]).text.length); at = { file: files[0], from: n, to: n, quote } }
    threads.push({ id, ...at, about: at.quote, status: 'open', rounds: [{ id: randomUUID(), at: Number(c.at) || Date.now(), ask, by, replies: [] }], selected: '', applied: [], updated: 0 })
  }
  if (threads.length && lost === threads.length && lost > 1) throw new Refused(400, 'None of these comments match this paper. Is it the right one?')
  return { by, threads, old, lost }
}
