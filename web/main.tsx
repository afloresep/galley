import 'katex/dist/katex.min.css'
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { changedParagraphs, placeAll } from '../shared/edits.ts'
import { startOf } from '../shared/latex.ts'
import type { Build, Context, Edit, Pick, State, Status, Thread, Version } from '../shared/types.ts'
import { api, ApiError, remember, remembered } from './api.ts'
import { diffHtml, Manuscript, type Look } from './editor.ts'
import { fits, lastRound, Panel, shownReply, TABS, type Actions, type Tab } from './Panel.tsx'
import { Home } from './Home.tsx'
import { Pdf, type Spot } from './Pdf.tsx'
import './style.css'

type View = 'changes' | 'final' | 'original'
type Pending = { from: number; to: number; box: DOMRect | null }
const typing = (e: EventTarget | null) => e instanceof HTMLElement && (e.isContentEditable || /^(TEXTAREA|INPUT|SELECT)$/.test(e.tagName))

function App({ first }: { first: State }) {
  const [state, setState] = useState(first)
  const { project, models, rules, outline } = state
  // A main file that only lists the others is no place to start reading.
  const [file, setFile] = useState(() => (outline.some(h => h.file === project.main) ? project.main : outline[0]?.file ?? project.main))
  const start = JSON.stringify(startOf(outline, file) ?? null)
  const ctx = useMemo<Context>(() => ({ ...state.ctx, start: JSON.parse(start) ?? undefined }), [state.ctx, start])
  const [source, setSource] = useState<string | null>(null)
  const [saved, setSaved] = useState<'saved' | 'saving' | 'offline'>('saved')
  const [conflict, setConflict] = useState<{ text: string; hash: string } | null>(null)
  const [view, setView] = useState<View>('changes')
  const [tab, setTab] = useState<Tab>('open')
  const [active, setActive] = useState('')
  const [editing, setEditing] = useState(false)
  const [pending, setPending] = useState<Pending | null>(null)
  const [picks, setPicksRaw] = useState<Pick[]>(() => {
    const known = remembered<Pick[]>('picks', []).filter(p => first.models.some(m => m.id === p.model))
    const best = first.models.find(m => /neon/i.test(m.label)) ?? first.models[0]
    return known.length ? known : best ? [{ model: best.id, effort: 'medium' }] : []
  })
  // The first list of models can arrive after the page.
  useEffect(() => { const best = models.find(m => /neon/i.test(m.label)) ?? models[0]; if (!picks.length && best) setPicksRaw([{ model: best.id, effort: 'medium' }]) }, [models])
  const setPicks = (p: Pick[]) => { setPicksRaw(p); remember('picks', p) }
  const [showOutline, setOutline] = useState(innerWidth >= 1180)
  const [showPdf, setShowPdf] = useState(false)
  const [build, setBuild] = useState<Build | null>(null)
  const [building, setBuilding] = useState(false)
  const [spot, setSpot] = useState<Spot | null>(null)
  const [menu, setMenu] = useState(false)
  const [past, setPast] = useState(false)
  const [toast, setToast] = useState('')

  const host = useRef<HTMLDivElement>(null), ms = useRef<Manuscript | null>(null), composer = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const base = useRef(''), dirty = useRef(false), timer = useRef(0), chain = useRef<Promise<unknown>>(Promise.resolve()), jump = useRef<((m: Manuscript) => void) | null>(null)
  const live = useRef({ file, active, view }); live.current = { file, active, view }

  const say = useCallback((s: string) => setToast(s), [])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(''), 3200); return () => clearTimeout(t) }, [toast])
  const failed = useCallback((e: unknown) => say((e as Error).message), [say])

  const threads = useMemo(() => [...state.threads].sort((a, b) => project.files.indexOf(a.file) - project.files.indexOf(b.file) || a.from - b.from), [state.threads, project.files])
  const put = useCallback((t: Thread) => setState(s => ({ ...s, threads: s.threads.some(x => x.id === t.id) ? s.threads.map(x => (x.id === t.id && x.updated <= t.updated ? t : x)) : [...s.threads, t] })), [])
  const current = threads.find(t => t.id === active)

  // ---------- saving ----------
  const save = useCallback((label?: string): Promise<boolean> => {
    clearTimeout(timer.current)
    const job = chain.current.then(async () => {
      const m = ms.current; if (!m || live.current.view !== 'changes') return true
      const text = m.text, path = live.current.file
      setSaved('saving')
      try {
        const r = await api('PUT', '/file', { path, text, base: base.current, anchors: m.anchors(), label })
        base.current = r.hash; dirty.current = ms.current === m && m.text !== text; setSaved('saved')
        setState(s => ({ ...s, ctx: r.ctx, outline: r.outline })); return true
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) setConflict({ text: e.body.text, hash: e.body.hash }); else { setSaved('offline'); failed(e) }
        return false
      }
    })
    chain.current = job; return job
  }, [failed])
  const changed = useCallback(() => { dirty.current = true; setSaved('saving'); setSource(ms.current!.text); clearTimeout(timer.current); timer.current = window.setTimeout(() => void save(), 700) }, [save])
  useEffect(() => { const f = (e: BeforeUnloadEvent) => { if (dirty.current) { void save(); e.preventDefault() } }; addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f) }, [save])

  // ---------- server events ----------
  useEffect(() => {
    let opened = false
    const es = new EventSource('api/events')
    es.onopen = () => { if (opened) void api<State>('GET', '/state').then(setState).catch(() => {}); opened = true; setSaved(s => (s === 'offline' ? 'saved' : s)) }
    es.onmessage = m => {
      const { type, data } = JSON.parse(m.data)
      if (type === 'thread') put(data)
      else if (type === 'gone') setState(s => ({ ...s, threads: s.threads.filter(t => t.id !== data) }))
      else if (type === 'models') setState(s => ({ ...s, models: data }))
      else if (type === 'context') setState(s => ({ ...s, ...data }))
      else if (type === 'build') setBuild(data)
      else if (type === 'file' && data.file === live.current.file) {
        if (dirty.current) setConflict(data)
        else { base.current = data.hash; if (live.current.view === 'changes') ms.current?.replace(data.text); setSource(data.text); say('Updated from disk') }
      }
    }
    return () => es.close()
  }, [put, say])

  // ---------- the text ----------
  const look = useMemo<Look>(() => ({
    ctx,
    marks: threads.filter(t => t.file === file).map(t => ({ id: t.id, from: t.from, to: t.to, quote: t.quote, on: t.id === active, quiet: TABS.done.includes(t.status) })),
    edits: current && current.file === file && (current.status === 'open' || current.status === 'later') && !editing ? shownReply(current)?.edits ?? [] : [],
    near: current?.from ?? 0,
  }), [ctx, threads, file, active, current, editing])
  const lookRef = useRef(look); lookRef.current = look

  useEffect(() => {
    let gone = false, m: Manuscript | null = null
    void (async () => {
      const now = await api('GET', '/file?path=' + encodeURIComponent(file))
      let text: string = now.text
      if (view === 'original') { const vs = await api<Version[]>('GET', '/history'); const o = vs.length ? await api('GET', `/history/${vs.at(-1)!.rev}?path=${encodeURIComponent(file)}`) : null; text = o?.text ?? text }
      if (view === 'final') {
        const all = lookRef.current.marks.flatMap(k => { const t = threads.find(x => x.id === k.id)!; const r = shownReply(t); return t.status === 'open' && fits(text, r, t) ? placeAll(text, r!.edits, t.from)! : [] }).sort((a, b) => b.from - a.from)
        let edge = Infinity
        for (const e of all) if (e.to <= edge) { text = text.slice(0, e.from) + e.new + text.slice(e.to); edge = e.from }
      }
      if (gone) return
      base.current = now.hash; dirty.current = false; setSource(now.text)
      const quiet: Look = { ctx: lookRef.current.ctx, marks: [], edits: [], near: 0 }
      m = ms.current = new Manuscript(host.current!, text, view === 'changes' ? lookRef.current : quiet, {
        select: r => { setPending(r); if (r && !r.box) composer.current?.focus() },
        change: changed,
        pick: id => { if (live.current.active !== id) openThread(id, false) },
        openFile: n => { const f = project.files.find(x => x === n || x === n + '.tex'); if (f) void goFile(f) },
      }, view === 'changes' ? 'edit' : 'read')
      if (jump.current) { const j = jump.current; jump.current = null; requestAnimationFrame(() => m && j(m)) }
    })().catch(failed)
    return () => { gone = true; m?.destroy(); if (ms.current === m) ms.current = null; setPending(null) }
  }, [file, view])

  useEffect(() => {
    const m = ms.current; if (!m) return
    if (view !== 'changes') { m.look({ ctx, marks: [], edits: [], near: 0 }); return }
    // The editor knows where a passage moved while typing; the server only knows after a save.
    const here = new Map(m.anchors().map(a => [a.id, a]))
    m.look({ ...look, marks: look.marks.map(k => ({ ...k, ...(dirty.current && here.has(k.id) ? { from: here.get(k.id)!.from, to: here.get(k.id)!.to } : {}) })) })
  }, [look, view, source === null])

  const goFile = async (f: string, then?: (m: Manuscript) => void) => {
    if (f === live.current.file && live.current.view === 'changes') { if (ms.current) then?.(ms.current); return }
    if (dirty.current) await save()
    jump.current = then ?? null; setFile(f); setView('changes')
  }
  const openThread = (id: string, scroll = true) => {
    const t = threadsRef.current.find(x => x.id === id); if (!t) return
    setActive(id); setEditing(false); setTab((Object.keys(TABS) as Tab[]).find(k => TABS[k].includes(t.status))!)
    void goFile(t.file, scroll ? m => m.show(m.anchors().find(a => a.id === id)?.from ?? t.from) : undefined)
    requestAnimationFrame(() => document.getElementById('opened')?.focus({ preventScroll: true }))
  }
  const threadsRef = useRef(threads); threadsRef.current = threads
  const switchView = async (v: View) => { if (dirty.current) await save(); setView(v) }

  const showInPdf = useCallback(async (pos: number) => {
    const m = ms.current; if (!m || live.current.view !== 'changes') return
    const s = await api('GET', `/to-pdf?file=${encodeURIComponent(live.current.file)}&line=${m.lineAt(pos)}`).catch(() => null)
    if (s) setSpot({ ...s, at: Date.now() })
  }, [])
  useEffect(() => { if (showPdf && build?.pdf && current && current.file === file) void showInPdf(current.from) }, [active, showPdf, build?.pdf])

  // ---------- PDF ----------
  const compile = useCallback(async () => { setBuilding(true); try { if (dirty.current) await save(); setBuild(await api<Build>('POST', '/build')) } catch (e) { failed(e) } setBuilding(false) }, [save, failed])
  const settled = saved === 'saved' ? base.current : ''
  const compiled = useRef('')
  useEffect(() => {
    if (!showPdf || !settled || compiled.current === settled) return
    const t = setTimeout(() => { compiled.current = settled; void compile() }, compiled.current ? 1200 : 0); return () => clearTimeout(t)
  }, [showPdf, settled, compile])
  const togglePdf = () => { if (!showPdf && innerWidth < 1640) setOutline(false); setShowPdf(!showPdf) }

  // ---------- actions ----------
  const patch = (t: Thread, b: object) => api<Thread>('PATCH', `/threads/${t.id}`, b).then(put).catch(failed)
  const next = (from: Thread) => {
    const open = threadsRef.current.filter(t => t.status === 'open' && t.id !== from.id), i = open.findIndex(t => project.files.indexOf(t.file) > project.files.indexOf(from.file) || (t.file === from.file && t.from >= from.from))
    const n = open[i] ?? open[0]
    if (n && tab === 'open') openThread(n.id); else if (tab === 'open') setActive('')
  }
  const act: Actions = {
    open: id => openThread(id),
    tab: t => { setTab(t); setEditing(false) },
    select: (t, reply) => { put({ ...t, selected: reply }); void patch(t, { selected: reply }) },
    accept: async (t, edits) => {
      const done = view === 'changes' && t.file === file ? ms.current?.apply(edits, t.from) : null
      if (!done) { say(view === 'changes' ? 'The text has changed, so this suggestion no longer fits' : 'Switch to Changes to accept suggestions'); return }
      setEditing(false); put({ ...t, status: 'accepted', applied: done })
      await patch(t, { status: 'accepted', applied: done })
      if (await save('Accepted: ' + lastRound(t).ask)) say('Accepted and saved')
      next(t)
    },
    status: (t, s: Status) => { setEditing(false); put({ ...t, status: s }); void patch(t, { status: s }); if (s === 'open') setTab('open'); else next(t) },
    reopen: async t => {
      let back = true
      if (t.status === 'accepted') {
        await goFile(t.file)
        back = !!(t.applied.every(e => e.new) && ms.current?.apply(t.applied.map(e => ({ old: e.new, new: e.old })), t.from))
        if (back) await save('Undid: ' + lastRound(t).ask)
      }
      await patch(t, { status: 'open', applied: [] }); setTab('open'); setActive(t.id)
      if (!back) say('Reopened. The accepted text was edited since, so it was left as it is')
    },
    again: t => { void api<Thread>('POST', `/threads/${t.id}/messages`, { again: true, picks }).then(put).catch(failed) },
    stop: t => { void api<Thread>('POST', `/threads/${t.id}/stop`).then(put).catch(failed) },
    remove: t => { void api('DELETE', `/threads/${t.id}`).then(() => setActive('')).catch(failed) },
    send: async (text, draft) => {
      try {
        if (pending) {
          if (dirty.current && !(await save())) return false
          const t = await api<Thread>('POST', '/threads', { file, from: pending.from, to: pending.to, text, picks, draft })
          put(t); setPending(null); ms.current?.clearSelection(); setTab('open'); setActive(t.id)
        } else if (current) { if (dirty.current) await save(); put(await api<Thread>('POST', `/threads/${current.id}/messages`, { text, picks })); setTab('open') }
        return true
      } catch (e) { failed(e); return false }
    },
    sendDrafts: () => { void (dirty.current ? save() : Promise.resolve(true)).then(() => api('POST', '/drafts', { picks })).catch(failed) },
    forget: () => { setPending(null); ms.current?.clearSelection() },
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save('Saved by hand').then(ok => ok && say('Version saved')); return }
    if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey || past) return
    const list = threads.filter(t => TABS[tab].includes(t.status)), i = list.findIndex(t => t.id === active)
    if (e.key === 'j' && list[i + 1]) { e.preventDefault(); openThread(list[i + 1].id) }
    if (e.key === 'k' && list[i - 1]) { e.preventDefault(); openThread(list[i - 1].id) }
    const t = current; if (!t || (t.status !== 'open' && t.status !== 'later')) return
    const r = shownReply(t), ok = source !== null && fits(source, r, t), rs = lastRound(t).replies, busy = rs.some(a => a.state === 'running' || a.state === 'waiting')
    if (e.key === 'a' && ok && !editing) { e.preventDefault(); act.accept(t, r!.edits) }
    if (e.key === 'e' && ok) { e.preventDefault(); setEditing(true) }
    if (e.key === 'r' && !busy) { e.preventDefault(); act.status(t, 'rejected') }
    if (e.key === 'l' && !busy && t.status === 'open') { e.preventDefault(); act.status(t, 'later') }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && rs.length > 1) { e.preventDefault(); const n = rs.findIndex(a => a.id === t.selected); act.select(t, rs[(n + (e.key === 'ArrowRight' ? 1 : -1) + rs.length) % rs.length].id) }
  }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])
  useEffect(() => { if (!menu) return; const f = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest('.export')) setMenu(false) }; addEventListener('mousedown', f); return () => removeEventListener('mousedown', f) }, [menu])

  const bringIn = async (f: File | undefined) => {
    if (!f) return
    try {
      let data: unknown
      try { data = JSON.parse(await f.text()) } catch { throw new Error('This is not a comments file from a review copy') }
      if (dirty.current && !(await save())) return
      const r = await api<{ by: string; threads: Thread[]; old: number; lost: number }>('POST', '/comments', data)
      r.threads.forEach(put); setTab('open')
      const n = r.threads.length
      say(n ? `${n} ${n === 1 ? 'comment' : 'comments'} from ${r.by}${r.lost ? `. ${r.lost} on text that has changed since` : ''}` : r.old ? `You already have these comments from ${r.by}` : 'This file has no comments')
    } catch (e) { failed(e) }
  }
  // A file dropped on the page would otherwise be typed into the paper.
  const dropped = useRef(bringIn); dropped.current = bringIn
  useEffect(() => {
    const over = (e: DragEvent) => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault() }
    const drop = (e: DragEvent) => { if (!e.dataTransfer?.types.includes('Files')) return; e.preventDefault(); e.stopPropagation(); void dropped.current(e.dataTransfer.files[0]) }
    addEventListener('dragover', over, true); addEventListener('drop', drop, true)
    return () => { removeEventListener('dragover', over, true); removeEventListener('drop', drop, true) }
  }, [])

  const setRules = (r: string[]) => { void api<string[]>('PUT', '/rules', { rules: r }).then(x => setState(s => ({ ...s, rules: x }))).catch(failed) }
  const count = (h: (typeof outline)[number], i: number) => {
    const nx = outline.slice(i + 1).find(x => x.file === h.file && x.level === 1)
    return h.level === 1 ? threads.filter(t => t.file === h.file && t.status === 'open' && t.from >= h.from && (!nx || t.from < nx.from)).length : 0
  }
  const pop = pending?.box

  return (
    <div className={'app' + (showOutline ? ' with-outline' : '') + (showPdf ? ' with-pdf' : '')}>
      <header>
        <a className="btn" href="../../" onClick={e => { if (dirty.current) { e.preventDefault(); void save().then(ok => { if (ok) location.href = '../../' }) } }}>Papers</a>
        <button className="btn icon" aria-label="Outline" aria-pressed={showOutline} onClick={() => setOutline(!showOutline)}><svg viewBox="0 0 16 16"><path d="M2.5 4h11M2.5 8h7M2.5 12h9" /></svg></button>
        <span className="file">{project.name}</span>
        {project.files.length > 1 ? <select aria-label="File" value={file} onChange={e => void goFile(e.target.value)}>{project.files.map(f => <option key={f}>{f}</option>)}</select> : <span className="dim">{file}</span>}
        <span className="dim saved" role="status">{saved === 'saved' ? 'Saved' : saved === 'saving' ? 'Saving' : 'Not saved'}</span>
        <span className="gap" />
        <div className="seg" role="group" aria-label="Show the text">
          {(['changes', 'final', 'original'] as View[]).map(v => <button key={v} aria-pressed={view === v} onClick={() => void switchView(v)} title={{ changes: 'Your text, with suggestions marked', final: 'As it would read with every open suggestion accepted', original: 'As it was when you first opened it here' }[v]}>{v[0].toUpperCase() + v.slice(1)}</button>)}
        </div>
        <button className="btn" aria-pressed={showPdf} onClick={togglePdf}>PDF</button>
        <button className="btn" onClick={() => void (dirty.current ? save() : Promise.resolve()).then(() => setPast(true))}>History</button>
        <div className="export">
          <button className="btn line" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}>Share</button>
          {menu && <div className="menu">{[['latex', 'LaTeX folder', '.zip'], ['pdf', 'PDF', '.pdf'], ['comments', 'Comments and decisions', '.md']].map(([k, n, x]) => <button key={k} onClick={async () => { setMenu(false); if (dirty.current) await save(); location.href = 'api/export/' + k }}>{n}<small>{x}</small></button>)}
            <p>With a collaborator</p>
            <button title="The whole paper in one file. They comment in their browser and send you a file back." onClick={async () => { setMenu(false); if (dirty.current) await save(); say('Preparing the review copy'); location.href = 'api/export/review' }}>Review copy to send<small>.html</small></button>
            <button onClick={() => { setMenu(false); picker.current?.click() }}>Import their comments<small>.json</small></button>
          </div>}
          <input ref={picker} type="file" accept=".json,application/json" hidden onChange={e => { void bringIn(e.target.files?.[0]); e.target.value = '' }} />
        </div>
      </header>

      {showOutline && <nav className="outline" aria-label="Outline">
        {outline.map((h, i) => <button key={h.file + h.from} className={'lv' + h.level} onClick={() => void goFile(h.file, m => m.show(h.from, 'start'))}>{h.number && <span className="n">{h.number}</span>}<span dangerouslySetInnerHTML={{ __html: h.html }} />{count(h, i) > 0 && <i>{count(h, i)}</i>}</button>)}
        <h2>Writing rules</h2>
        <p className="hint">Sent with every comment.</p>
        <ul>{rules.map((r, i) => <li key={r + i}>{r}<button aria-label={'Remove rule: ' + r} onClick={() => setRules(rules.filter((_, k) => k !== i))}><svg viewBox="0 0 16 16"><path d="m4.5 4.5 7 7m0-7-7 7" /></svg></button></li>)}</ul>
        <form onSubmit={e => { e.preventDefault(); const i = e.currentTarget.elements.namedItem('rule') as HTMLInputElement; if (i.value.trim()) { setRules([...rules, i.value.trim()]); i.value = '' } }}><input name="rule" aria-label="New writing rule" placeholder="Add a rule" autoComplete="off" /></form>
      </nav>}

      <main className={'doc view-' + view}>
        {conflict && <div className="notice" role="alert">{file} changed on disk while you were typing.<button className="btn line" onClick={() => { base.current = conflict.hash; setConflict(null); void save() }}>Keep my version</button><button className="btn line" onClick={() => { base.current = conflict.hash; ms.current?.replace(conflict.text); setSource(conflict.text); dirty.current = false; setSaved('saved'); setConflict(null) }}>Load the one on disk</button></div>}
        {view !== 'changes' && <div className="notice">{view === 'final' ? 'How the paper reads with every open suggestion accepted. Nothing here is saved.' : 'The paper as it was when you first opened it in Galley.'}<button className="btn line" onClick={() => setView('changes')}>Back to editing</button></div>}
        <div className="host" ref={host} />
        {source === null && <p className="empty">Opening {file}</p>}
      </main>
      {pop && view === 'changes' && <div className="pop" style={{ left: Math.max(8, Math.min(pop.left - 60, innerWidth - 240)), top: Math.min(pop.bottom + 6, innerHeight - 60) }}>
        <button onMouseDown={e => { e.preventDefault(); composer.current?.focus() }}>Comment</button>
        {ms.current?.hides(pending!.from, pending!.to) && <button onMouseDown={e => { e.preventDefault(); ms.current?.source(pending!.from, pending!.to) }}>Edit LaTeX</button>}
        {showPdf && <button onMouseDown={e => { e.preventDefault(); void showInPdf(pending.from) }}>Show in PDF</button>}
      </div>}

      {showPdf && <Pdf build={build} busy={building} spot={spot} onRebuild={() => void compile()} onSource={(f, l) => void goFile(f, m => { const at = m.posOfLine(l); m.show(at) })} />}
      <Panel {...{ threads, tab, active, ctx, source: source ?? '', file, editing, setEditing, models, picks, setPicks, act, composer }} pending={pending && ms.current ? ms.current.text.slice(pending.from, pending.to) : ''} />
      {past && <History files={project.files} ctx={ctx} onClose={() => setPast(false)} onRestored={() => { setPast(false); say('Version restored') }} onError={failed} />}
      <div className={'toast' + (toast ? ' show' : '')} role="status">{toast}</div>
    </div>
  )
}

function History({ files, ctx, onClose, onRestored, onError }: { files: string[]; ctx: Context; onClose: () => void; onRestored: () => void; onError: (e: unknown) => void }) {
  const [list, setList] = useState<Version[] | null>(null), [rev, setRev] = useState(''), [diff, setDiff] = useState<{ file: string; parts: Edit[] }[] | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => { dialog.current?.showModal(); void api<Version[]>('GET', '/history').then(v => { setList(v); setRev(v[1]?.rev ?? v[0]?.rev ?? '') }).catch(onError) }, [])
  useEffect(() => {
    if (!rev) return
    let off = false; setDiff(null)
    void Promise.all(files.map(async file => { const q = '?path=' + encodeURIComponent(file); const [a, b] = await Promise.all([api(`GET`, `/history/${rev}${q}`), api('GET', '/file' + q)]); return { file, parts: changedParagraphs(a.text ?? '', b.text) } })).then(d => { if (!off) setDiff(d.filter(x => x.parts.length)) }).catch(onError)
    return () => { off = true }
  }, [rev])
  const when = (t: number) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  return (
    <dialog ref={dialog} className="history" onClose={onClose} aria-label="History">
      <div className="versions">{list?.map((v, i) => <button key={v.rev} aria-pressed={v.rev === rev} onClick={() => setRev(v.rev)}><span>{v.label}</span><small>{when(v.at)}{i === 0 && ', latest saved version'}</small></button>)}</div>
      <div className="since">
        <div className="who"><b>Changed since this version</b><span className="gap" /><button className="btn line" disabled={!diff?.length} onClick={() => void api('POST', `/history/${rev}/restore`).then(onRestored).catch(onError)}>Restore this version</button><button className="btn" onClick={onClose}>Close</button></div>
        <div className="diffs">
          {diff?.length === 0 && <p className="empty">No changes since this version.</p>}
          {diff?.map(d => <div key={d.file}>{files.length > 1 && <h3>{d.file}</h3>}{d.parts.map((p, i) => <p key={i} dangerouslySetInnerHTML={{ __html: diffHtml({ ...p, from: 0, to: 0 }, ctx) }} />)}</div>)}
        </div>
      </div>
    </dialog>
  )
}

function Start() {
  const [state, setState] = useState<State | null>(null), [error, setError] = useState('')
  useEffect(() => { void api<State>('GET', '/state').then(s => { document.title = `${s.project.name} · Galley`; setState(s) }).catch(e => setError(e.message)) }, [])
  if (error) return <p className="empty">{error}. <a href="/">See your papers</a></p>
  return state ? <App first={state} /> : <p className="empty">Opening the paper and looking for your models</p>
}
createRoot(document.getElementById('root')!).render(<StrictMode>{location.pathname.startsWith('/p/') ? <Start /> : <Home />}</StrictMode>)
