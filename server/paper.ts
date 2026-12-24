import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, rmSync, watch } from 'node:fs'
import type { ServerResponse } from 'node:http'
import { basename, join, relative, resolve } from 'node:path'
import { zipSync } from 'fflate'
import { place, placeAll } from '../shared/edits.ts'
import { readComments, reviewCopy } from './review.ts'
import type { Anchor, Context, Pick, Project, Reply, Round, Session, State, Thread } from '../shared/types.ts'
import { ask, Denied, writeNext, writePrompt, type Running } from './agents.ts'
import { Refused, sendFile, type Route } from './http.ts'
import { models, modelsReady, online, onModels, queue, readJson, unqueue, writeJson } from './models.ts'
import { build, figure, fromPdf, hash, isRev, dataFiles, outline, pdfPath, readContext, readSource, snapshot, toPdf, versions, versionText, writeSource } from './project.ts'
import { inside } from './archive.ts'

const RULES = ['No em dashes.', 'No Oxford commas.', 'Do not write "claim: evidence" sentences joined by a colon. Write one plain sentence.', 'No undefined jargon or internal project names. Use the words peer papers use.']
const RETRY = 15_000

export type Paper = { project: Project; routes: Route[]; flush: () => void }

/** Everything about one open paper: its text, comments, models at work and history. */
export async function openPaper(project: Project): Promise<Paper> {
  const store = join(project.dir, '.galley')
  const save = (name: string, data: unknown) => writeJson(join(store, name), data)
  const threads = new Map(readJson<Thread[]>(join(store, 'threads.json'), []).map(t => [t.id, { ...t, about: t.about ?? t.quote }]))
  let rules = readJson<string[]>(join(store, 'rules.json'), RULES)
  let ctx: Context = readContext(project)
  const running = new Map<string, Running>()

  // Replies that were in progress when the app closed will never arrive.
  for (const t of threads.values()) for (const r of t.rounds) for (const a of r.replies) if (a.state === 'running') { a.state = 'error'; a.text = 'Galley closed before this answer arrived. Ask again to retry.' }

  const listeners = new Set<ServerResponse>()
  const tell = (type: string, data: unknown) => { for (const l of listeners) l.write(`data: ${JSON.stringify({ type, data })}\n\n`) }
  onModels(m => tell('models', m))

  let pending: NodeJS.Timeout | null = null
  const flush = () => { if (pending) clearTimeout(pending); pending = null; save('threads.json', [...threads.values()]) }
  // Always newer than before, even within one millisecond, so pages can tell which state is the latest.
  const touch = (t: Thread) => { t.updated = Math.max(Date.now(), t.updated + 1); pending ??= setTimeout(flush, 300); tell('thread', t) }

  /** Finds each comment's passage again after the file changed somewhere else. */
  const settle = (file: string, text: string) => {
    for (const t of threads.values()) {
      if (t.file !== file || text.slice(t.from, t.to) === t.quote) continue
      const p = place(text, { old: t.quote, new: '' }, t.from)
      t.from = p ? p.from : Math.min(t.from, text.length); t.to = p ? p.to : t.from
      touch(t)
    }
  }
  for (const f of project.files) settle(f, readSource(project, f).text)

  const known = new Map(project.files.map(f => [f, hash(readSource(project, f).text)]))
  await snapshot(project, 'Opened')
  for (const f of project.files) {
    let wait: NodeJS.Timeout | undefined
    // Watch the folder: editors replace files, which would end a watch on the file itself.
    watch(join(project.dir, f, '..'), (_, name) => {
      if (name !== f.split('/').at(-1)) return
      clearTimeout(wait)
      wait = setTimeout(() => {
        try {
          const text = readSource(project, f).text, h = hash(text)
          if (h === known.get(f)) return
          known.set(f, h); ctx = readContext(project)
          void snapshot(project, 'Changed outside Galley').catch(() => {})
          // Text first: open pages move their comments with it, then get the exact places from settle.
          tell('file', { file: f, text, hash: h }); settle(f, text); tell('context', { ctx, outline: outline(project, ctx) })
        } catch { /* mid-replace; the next event has it */ }
      }, 120)
    }).on('error', () => {})
  }

  // ---------- asking models ----------
  const checked = (b: { picks?: Pick[] }) => {
    const picks = (b.picks ?? []).slice(0, 3)
    if (!picks.length || picks.some(p => !models.some(m => m.id === p.model))) throw new Refused(400, 'Pick a model first')
    return picks
  }

  const where = (path: string) => (inside(project.context, path) ? relative(project.context, path) : path)

  /** The whole paper as it is on disk now. */
  const paperNow = () => project.files.map(f => { const { text } = readSource(project, f); return { file: where(join(project.dir, f)), text, hash: hash(text) } })
  /** The conversation a model can go on with: it answered the question just before this one. */
  const session = (t: Thread, round: Round, model: string) => { const x = t.sessions?.[model], before = t.rounds[t.rounds.indexOf(round) - 1]; return x && before && x.round === before.id ? x : undefined }

  /** Written when the comment is really sent, so a comment that waited is asked about the text as it is then. */
  function promptFor(t: Thread, round: Round, model: string, now: ReturnType<typeof paperNow>, old?: Session) {
    // Gemini takes the prompt as one argument, which Linux limits to 128 KB.
    let room = model.startsWith('gemini:') ? 90_000 : 400_000
    const files: { file: string; text: string }[] = [], rest: string[] = [], own = where(join(project.dir, t.file))
    // The commented file first when space is short, but shown in the paper's order.
    const fit = new Set([...now].sort((a, b) => +(b.file === own) - +(a.file === own)).filter(f => { const size = Buffer.byteLength(f.text); if (size > room) return false; room -= size; return true }))
    for (const f of now) if (!old || old.files[f.file] !== f.hash) { if (fit.has(f)) files.push({ file: f.file, text: f.text }); else rest.push(f.file) }
    const source = readSource(project, t.file).text, at = source.indexOf('\n\n', t.to), from = Math.max(0, t.from - 5000), to = Math.min(source.length, Math.max(at, t.to) + 3000)
    const i = t.rounds.indexOf(round), who = (r: Round) => (r.by ? `${r.by} (a collaborator who read the paper)` : 'Author')
    // The model knows its own answers, but not what the others said.
    const talk = t.rounds.slice(old ? i - 1 : 0, i + 1).flatMap(r => [...(old && r !== round ? [] : [{ who: who(r), text: r.ask }]), ...(r === round ? [] : r.replies.filter(a => a.state === 'done' && !(old && a.model === model)).map(a => ({ who: a.label, text: a.text, edits: a.edits })))])
    return (old ? writeNext : writePrompt)({
      whole: !!t.whole, files, rest, file: own, line: source.slice(0, t.from).split('\n').length, passage: source.slice(t.from, t.to) || t.quote, around: rest.includes(own) ? source.slice(from, to) : '',
      talk, rules, data: dataFiles(project), paper: project.name, outline: outline(project, ctx).filter(h => h.level === 1).map(h => `${h.number} ${h.html.replace(/<[^>]+>/g, '')}`.trim()).join('; '),
    })
  }

  function answer(t: Thread, round: Round, a: Reply) {
    const provider = a.model.split(':')[0]
    Object.assign(a, { state: 'running', activity: 'Waiting for its turn', text: '', edits: [], read: [] })
    queue({
      key: a.id, provider, go: async () => {
        const began = Date.now(), still = () => a.state === 'running'
        const hold = () => Object.assign(a, { state: 'waiting', activity: '', read: [] })
        a.activity = 'Thinking'; touch(t)
        const up = await online(provider)
        if (!still()) return
        if (!up) { hold(); touch(t); return }
        const note = (activity: string, file?: string, web?: string) => {
          const full = file && resolve(project.context, file)
          if (full && [project.context, project.dir].some(d => inside(d, full)) && existsSync(full)) { const f = where(full); if (!a.read.includes(f)) a.read.push(f); a.activity = `${activity} ${basename(f)}` } else a.activity = file ? 'Reading' : activity
          if (web && !a.read.includes(web)) a.read.push(web)
          touch(t)
        }
        const now = paperNow(); let old = session(t, round, a.model), id = ''
        const attempt = () => {
          const r = ask(a.model, a.effort, promptFor(t, round, a.model, now, old), [project.context, project.dir], note, { session: old?.id, started: s => { id = s } })
          running.set(a.id, r); return r.answer
        }
        try {
          const out = await attempt().catch(e => {
            if (!still() || (e as Error).message === 'Stopped') throw e
            // The conversation may be gone, as on another computer. Then the model gets everything again.
            if (old) { old = undefined; return attempt() }
            if (e instanceof Denied) return attempt()
            throw e
          })
          if (id) t.sessions = { ...t.sessions, [a.model]: { id, round: round.id, files: Object.fromEntries(now.map(f => [f.file, f.hash])) } }
          a.text = out.reply; a.edits = out.edits; a.state = 'done'
        } catch (e) {
          const why = (e as Error).message
          // The connection may have dropped halfway.
          if (why !== 'Stopped' && !(await online(provider))) hold(); else { a.state = 'error'; a.text = why }
        }
        running.delete(a.id); a.activity = ''; a.seconds = Math.round((Date.now() - began) / 1000)
        const text = readSource(project, t.file).text, usable = (x: Reply) => x.state === 'done' && x.edits.length > 0 && (!!t.whole || !!placeAll(text, x.edits, t.from))
        const shown = round.replies.find(x => x.id === t.selected)
        if (!shown || (shown.state !== 'running' && !usable(shown) && usable(a))) t.selected = a.id
        touch(t)
      },
    })
  }

  function send(t: Thread, round: Round, picks: Pick[]) {
    for (const p of picks) {
      const m = models.find(x => x.id === p.model)
      if (!m) throw new Refused(400, 'That model is not available')
      const a: Reply = { id: randomUUID(), model: m.id, label: m.label, effort: m.efforts.includes(p.effort) ? p.effort : m.efforts.at(-1) ?? 'medium', state: 'running', activity: '', text: '', edits: [], read: [], seconds: 0 }
      round.replies.push(a); answer(t, round, a)
    }
    t.selected = round.replies[0].id
    touch(t)
  }

  /** Comments written without internet go out as soon as their provider can be reached. */
  async function resume() {
    const held = [...threads.values()].flatMap(t => t.rounds.flatMap(round => round.replies.filter(a => a.state === 'waiting').map(a => ({ t, round, a, provider: a.model.split(':')[0] }))))
    for (const p of new Set(held.map(h => h.provider))) if (await online(p))
      for (const h of held) if (h.provider === p && h.a.state === 'waiting' && threads.has(h.t.id)) { answer(h.t, h.round, h.a); touch(h.t) }
  }

  const thread = (id: string) => threads.get(id) ?? (() => { throw new Refused(404, 'That comment no longer exists') })()
  const stop = (t: Thread) => {
    for (const r of t.rounds) {
      for (const a of r.replies) if (a.state === 'running') { unqueue(a.id); const go = running.get(a.id); if (go) go.cancel(); else { a.state = 'error'; a.text = 'Stopped' } }
      r.replies = r.replies.filter(a => a.state !== 'waiting')
    }
    // A comment that never left goes back to being a draft.
    if (t.rounds.length === 1 && !t.rounds[0].replies.length) t.status = 'draft'
    const all = t.rounds.flatMap(r => r.replies)
    if (!all.some(a => a.id === t.selected)) t.selected = all.at(-1)?.id ?? ''
  }

  let building: Promise<unknown> | null = null
  const make = () => (building ??= build(project).then(b => { ctx = readContext(project); tell('build', b); tell('context', { ctx, outline: outline(project, ctx) }); return b }).finally(() => { building = null }))

  function decisions() {
    const names: Record<string, string> = { accepted: 'Accepted', rejected: 'Rejected', open: 'Open', later: 'Later', draft: 'Not sent' }
    const out = [`# Comments on ${project.name}`, '']
    for (const t of [...threads.values()].sort((a, b) => a.file.localeCompare(b.file) || a.from - b.from)) {
      out.push(`## ${names[t.status]}: ${t.whole ? 'chat about the whole paper' : t.file}`, '', ...(t.whole ? [] : [...t.about.split('\n').map(l => '> ' + l), '']))
      for (const r of t.rounds) { out.push(`**${r.by ?? 'Author'}:** ${r.ask}`, ''); for (const a of r.replies) if (a.state === 'done') out.push(`**${a.label}:** ${a.text}`, '', ...a.edits.flatMap(e => ['Suggested:', '', '```latex', e.new, '```', ''])) }
      if (t.applied.length) out.push('**Final text:**', '', ...t.applied.flatMap(e => ['```latex', e.new, '```', '']))
    }
    return out.join('\n')
  }

  function archive() {
    const files: Record<string, Uint8Array> = {}, skip = /\.(aux|log|out|blg|fls|fdb_latexmk|toc|lof|lot)$|\.synctex\.gz$/
    const walk = (d: string) => { for (const e of readdirSync(join(project.dir, d), { withFileTypes: true })) { if (e.name.startsWith('.') || skip.test(e.name)) continue; const p = join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) files[p] = readFileSync(join(project.dir, p)) } }
    walk(''); return Buffer.from(zipSync(files))
  }

  // ---------- http ----------
  const routes: Route[] = [
    ['GET', /^\/api\/events$/, (_, __, ___, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' }); res.write(':ok\n\n')
      listeners.add(res); const beat = setInterval(() => res.write(':\n\n'), 25_000); res.on('close', () => { listeners.delete(res); clearInterval(beat) })
    }],
    ['DELETE', /^\/api\/notice$/, () => { rmSync(join(store, 'notice.txt'), { force: true }); return {} }],
    ['GET', /^\/api\/state$/, async () => { if (!models.length) await Promise.race([modelsReady, new Promise(r => setTimeout(r, 8000))]); return { project, threads: [...threads.values()], rules, models, ctx, outline: outline(project, ctx), notice: existsSync(join(store, 'notice.txt')) ? readFileSync(join(store, 'notice.txt'), 'utf8') : '' } satisfies State }],
    ['GET', /^\/api\/file$/, (_, __, url) => { const { text } = readSource(project, url.searchParams.get('path') ?? ''); return { text, hash: hash(text) } }],
    ['PUT', /^\/api\/file$/, async (_, b) => {
      const file = String(b.path), now = readSource(project, file).text
      if (hash(now) !== b.base) throw new Refused(409, 'This file changed on disk', { text: now, hash: hash(now) })
      const text = String(b.text), h = hash(text)
      known.set(file, h)
      if (text !== now) writeSource(project, file, text)
      for (const a of (b.anchors ?? []) as Anchor[]) { const t = threads.get(a.id); if (t && t.file === file && (t.from !== a.from || t.to !== a.to)) { Object.assign(t, { from: a.from, to: a.to, quote: a.quote || t.quote }); pending ??= setTimeout(flush, 300) } }
      if (b.label) await snapshot(project, String(b.label).replace(/\s+/g, ' ').slice(0, 120))
      ctx = readContext(project)
      return { hash: h, ctx, outline: outline(project, ctx) }
    }],
    ['POST', /^\/api\/threads$/, (_, b) => {
      const whole = b.whole === true, name = whole ? project.main : String(b.file)
      const source = readSource(project, name).text, from = whole ? 0 : Math.max(0, b.from | 0), to = whole ? 0 : Math.min(source.length, b.to | 0)
      if ((!whole && to <= from) || !String(b.text).trim()) throw new Refused(400, 'Select some text and write a comment')
      const round: Round = { id: randomUUID(), at: Date.now(), ask: String(b.text).trim(), replies: [] }
      const t: Thread = { id: randomUUID(), ...(whole && { whole }), file: name, from, to, quote: source.slice(from, to), about: source.slice(from, to), status: b.draft ? 'draft' : 'open', rounds: [round], selected: '', applied: [], updated: 0 }
      const picks = b.draft ? [] : checked(b)
      threads.set(t.id, t)
      if (b.draft) touch(t); else send(t, round, picks)
      return t
    }],
    // Suggestions from a chat become comments of their own, each on its passage. All of them, or only number `index`.
    ['POST', /^\/api\/threads\/([\w-]+)\/split$/, (m, b) => {
      const t = thread(m[1]), round = t.rounds.find(r => r.replies.some(a => a.id === b.reply)), a = round?.replies.find(x => x.id === b.reply)
      if (!t.whole || !round || !a) throw new Refused(400, 'These suggestions are not there any more')
      const made: Thread[] = [], want = a.edits.map((e, i) => ({ e, i })).filter(({ i }) => (b.index === undefined || b.index === i) && !threads.has(a.made?.[i] ?? ''))
      for (const { e, i } of want) for (const f of project.files) {
        const p = place(readSource(project, f).text, e, 0); if (!p) continue
        const own: Reply = { ...a, id: randomUUID(), text: '', edits: [{ old: p.old, new: e.new }], read: [], seconds: 0, made: undefined }
        const x: Thread = { id: randomUUID(), chat: t.id, file: f, from: p.from, to: p.to, quote: p.old, about: p.old, status: 'open', rounds: [{ id: randomUUID(), at: Date.now(), ask: round.ask, by: round.by, replies: [own] }], selected: own.id, applied: [], updated: 0 }
        made.push(x); a.made = { ...a.made, [i]: x.id }
        break
      }
      if (want.length && !made.length) throw new Refused(400, want.length > 1 ? 'The text has changed, so these suggestions no longer fit' : 'The text has changed, so this suggestion no longer fits')
      for (const x of made) { threads.set(x.id, x); touch(x) }
      touch(t); return { thread: t, made, lost: want.length - made.length }
    }],
    ['POST', /^\/api\/threads\/([\w-]+)\/messages$/, (m, b) => {
      const t = thread(m[1]), text = String(b.text ?? '').trim(), picks = checked(b)
      if (b.again) { const r = t.rounds.at(-1)!; t.status = 'open'; send(t, r, picks); return t }
      if (!text) throw new Refused(400, 'Write a reply first')
      if (t.rounds.some(r => r.replies.some(a => a.state === 'running'))) throw new Refused(409, 'Wait for the answer, or stop it first')
      const round: Round = { id: randomUUID(), at: Date.now(), ask: text, replies: [] }
      // A question still waiting for internet travels with this one.
      for (const r of t.rounds) r.replies = r.replies.filter(a => a.state !== 'waiting')
      t.rounds.push(round); t.status = 'open'; send(t, round, picks); return t
    }],
    // Comments from a review copy. No model is asked until the author wants one.
    ['POST', /^\/api\/comments$/, (_, b) => { const r = readComments(project, b, threads); for (const t of r.threads) { threads.set(t.id, t); touch(t) } return r }],
    ['POST', /^\/api\/drafts$/, (_, b) => { const picks = checked(b); for (const t of threads.values()) if (t.status === 'draft') { t.status = 'open'; send(t, t.rounds.at(-1)!, picks) } return {} }],
    ['POST', /^\/api\/threads\/([\w-]+)\/stop$/, m => { const t = thread(m[1]); stop(t); touch(t); return t }],
    ['PATCH', /^\/api\/threads\/([\w-]+)$/, (m, b) => {
      const t = thread(m[1])
      if (['open', 'later', 'accepted', 'rejected'].includes(b.status)) t.status = b.status
      if (typeof b.selected === 'string') t.selected = b.selected
      if (Array.isArray(b.applied)) t.applied = b.applied.map((e: any) => ({ old: String(e.old), new: String(e.new) }))
      touch(t); return t
    }],
    ['DELETE', /^\/api\/threads\/([\w-]+)$/, m => { stop(thread(m[1])); threads.delete(m[1]); flush(); tell('gone', m[1]); return {} }],
    ['PUT', /^\/api\/rules$/, (_, b) => { rules = (b.rules as unknown[]).map(r => String(r).trim()).filter(Boolean); save('rules.json', rules); return rules }],
    ['GET', /^\/api\/history$/, () => versions(project)],
    ['GET', /^\/api\/history\/(\w+)$/, (m, _, url) => versionText(project, m[1], url.searchParams.get('path') ?? '').then(text => ({ text }))],
    ['POST', /^\/api\/history\/(\w+)\/restore$/, async m => {
      if (!isRev(m[1])) throw new Refused(400, 'No such version')
      await snapshot(project, 'Before restoring')
      const old = await Promise.all(project.files.map(async f => [f, await versionText(project, m[1], f)] as const))
      for (const [f, text] of old) if (text !== null) { known.set(f, hash(text)); writeSource(project, f, text); tell('file', { file: f, text, hash: hash(text) }); settle(f, text) }
      await snapshot(project, 'Restored an earlier version')
      ctx = readContext(project); tell('context', { ctx, outline: outline(project, ctx) }); return {}
    }],
    ['POST', /^\/api\/build$/, () => make()],
    ['GET', /^\/api\/pdf$/, (_, __, ___, res) => sendFile(res, pdfPath(project), 'application/pdf')],
    ['GET', /^\/api\/to-pdf$/, (_, __, url) => toPdf(project, url.searchParams.get('file') ?? '', Number(url.searchParams.get('line')))],
    ['GET', /^\/api\/from-pdf$/, (_, __, url) => fromPdf(project, Number(url.searchParams.get('page')), Number(url.searchParams.get('x')), Number(url.searchParams.get('y')))],
    ['GET', /^\/api\/figure$/, async (_, __, url, res) => { const f = await figure(project, url.searchParams.get('path') ?? ''); if (!f) throw new Refused(404, 'No such figure'); return sendFile(res, f.path, f.type) }],
    ['GET', /^\/api\/export\/(latex|pdf|comments|review)$/, async (m, _, __, res) => {
      const name = project.name.replace(/[^\w.-]+/g, '-')
      const give = (data: Buffer | string, ext: string, type: string) => { res.writeHead(200, { 'content-type': type, 'content-disposition': `attachment; filename="${name}${m[1] === 'review' ? '-review' : ''}.${ext}"` }); res.end(data) }
      if (m[1] === 'latex') give(archive(), 'zip', 'application/zip')
      else if (m[1] === 'review') give(await reviewCopy(project, ctx), 'html', 'text/html; charset=utf-8')
      else if (m[1] === 'comments') give(decisions(), 'md', 'text/markdown; charset=utf-8')
      else { const b = (await make()) as { pdf: boolean }; if (!b.pdf) throw new Refused(500, 'The paper did not compile'); give(readFileSync(pdfPath(project)), 'pdf', 'application/pdf') }
    }],
  ]
  // Figure and table numbers come from a compiled paper.
  if (!Object.keys(ctx.refs).length) void make()
  setInterval(() => void resume(), RETRY).unref(); void resume()
  return { project, routes, flush }
}
