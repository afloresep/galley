import 'katex/dist/katex.min.css'
import { BookOpenCheck, ChevronDown, ChevronLeft, ChevronRight, Code, FileArchive, FileDown, FileInput, FileText, History as Past, MessageSquarePlus, MessagesSquare, PanelLeft, Plus, Share, Sheet, X } from 'lucide-react'
import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { changedParagraphs, placeAll } from '../shared/edits.ts'
import { startOf } from '../shared/latex.ts'
import type { Build, Context, Edit, Pick, State, Status, Thread, Version } from '../shared/types.ts'
import { api, ApiError, CTRL, remember, remembered } from './api.ts'
import { Compose } from './Compose.tsx'
import { Menu } from './Composer.tsx'
import { diffHtml, Manuscript, type Look } from './editor.ts'
import { answers, fits, isBusy, lastRound, Panel, shownReply, tabOf, TABS, type Actions, type Tab } from './Panel.tsx'
import { Home } from './Home.tsx'
import { Pdf, type Spot } from './Pdf.tsx'
import './style.css'

type View = 'changes' | 'final' | 'original'
type Pending = { from: number; to: number; box: DOMRect | null }
type Place = { file: string; from: number; to: number }
const PAPER = location.pathname.split('/')[2] ?? ''
const best = (l: State['models']) => l.find(m => /neon/i.test(m.label)) ?? l[0]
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
    const b = best(first.models)
    return known.length ? known : b ? [{ model: b.id, effort: 'medium' }] : []
  })
  // The first list of models can arrive after the page.
  useEffect(() => { const b = best(models); if (!picks.length && b) setPicksRaw([{ model: b.id, effort: 'medium' }]) }, [models])
  const setPicks = (p: Pick[]) => { setPicksRaw(p); remember('picks', p) }
  const [side, setSide] = useState<'comments' | 'chat'>('comments')
  const [chat, setChat] = useState('')
  /** A new comment being written. Its passage moves with the text. */
  const [composing, setComposing] = useState<Place | null>(null)
  /** What is being written in each thread, so moving between them loses nothing. */
  const [drafts, setDrafts] = useState<Record<string, string>>(() => remembered(`writing.${PAPER}`, {}))
  const write = useCallback((key: string, text: string) => setDrafts(d => { const n = { ...d, [key]: text }; if (!text) delete n[key]; remember(`writing.${PAPER}`, n); return n }), [])
  /** How many answers of each thread were read. */
  const [seen, setSeen] = useState<Record<string, number>>(() => remembered(`seen.${PAPER}`, Object.fromEntries(first.threads.map(t => [t.id, answers(t)]))))
  const [width, setWidth] = useState(() => remembered('panel', 400))
  const [showOutline, setOutline] = useState(innerWidth >= 1180)
  const [showPdf, setShowPdf] = useState(false)
  const [build, setBuild] = useState<Build | null>(null)
  const [building, setBuilding] = useState(false)
  const [spot, setSpot] = useState<Spot | null>(null)
  const [past, setPast] = useState(false)
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null)

  const host = useRef<HTMLDivElement>(null), ms = useRef<Manuscript | null>(null)
  const picker = useRef<HTMLInputElement>(null)
  const base = useRef(''), dirty = useRef(false), timer = useRef(0), chain = useRef<Promise<unknown>>(Promise.resolve()), jump = useRef<((m: Manuscript) => void) | null>(null)
  const live = useRef({ file, active, view }); live.current = { file, active, view }

  const say = useCallback((text: string, undo?: () => void) => setToast({ text, undo }), [])
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), toast.undo ? 7000 : 3600); return () => clearTimeout(t) }, [toast])
  const failed = useCallback((e: unknown) => say((e as Error).message), [say])

  const threads = useMemo(() => [...state.threads].sort((a, b) => project.files.indexOf(a.file) - project.files.indexOf(b.file) || a.from - b.from), [state.threads, project.files])
  const put = useCallback((t: Thread) => setState(s => ({ ...s, threads: s.threads.some(x => x.id === t.id) ? s.threads.map(x => (x.id === t.id && x.updated <= t.updated ? t : x)) : [...s.threads, t] })), [])
  const comments = useMemo(() => threads.filter(t => !t.whole), [threads])
  const chats = useMemo(() => threads.filter(t => t.whole).sort((a, b) => lastRound(b).at - lastRound(a).at), [threads])
  const current = comments.find(t => t.id === active)
  const reading = side === 'chat' ? chat : active
  const fresh = useMemo(() => new Set(threads.filter(t => t.id !== reading && answers(t) > (seen[t.id] ?? 0)).map(t => t.id)), [threads, seen, reading])
  useEffect(() => { const t = threads.find(x => x.id === reading); if (t && seen[t.id] !== answers(t)) setSeen(s => ({ ...s, [t.id]: answers(t) })) }, [threads, reading, seen])
  useEffect(() => remember(`seen.${PAPER}`, seen), [seen])

  // ---------- saving ----------
  const save = useCallback((label?: string): Promise<boolean> => {
    clearTimeout(timer.current)
    const job = chain.current.then(async () => {
      const m = ms.current; if (!m || live.current.view !== 'changes') return true
      const text = m.text, path = live.current.file, anchors = m.anchors()
      setSaved('saving')
      try {
        const r = await api('PUT', '/file', { path, text, base: base.current, anchors, label })
        base.current = r.hash; dirty.current = ms.current === m && m.text !== text; setSaved('saved')
        const at = new Map(anchors.map(a => [a.id, a])), moved = at.get('new')
        setState(s => ({ ...s, ctx: r.ctx, outline: r.outline, threads: s.threads.map(t => { const a = at.get(t.id); return a && (a.from !== t.from || a.to !== t.to) ? { ...t, from: a.from, to: a.to } : t }) }))
        if (moved) setComposing(c => c && { ...c, from: moved.from, to: moved.to })
        return true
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
    marks: [
      ...comments.filter(t => t.file === file).map(t => ({ id: t.id, from: t.from, to: t.to, quote: t.quote, on: t.id === active, quiet: TABS.done.includes(t.status), fresh: fresh.has(t.id) })),
      ...(composing?.file === file ? [{ id: 'new', from: composing.from, to: composing.to, quote: '', on: true, quiet: false }] : []),
    ],
    edits: current && current.file === file && (current.status === 'open' || current.status === 'later') && !editing ? shownReply(current)?.edits ?? [] : [],
    near: current?.from ?? 0,
  }), [ctx, comments, file, active, current, editing, fresh, composing])
  const lookRef = useRef(look); lookRef.current = look

  useEffect(() => {
    let gone = false, m: Manuscript | null = null
    void (async () => {
      const now = await api('GET', '/file?path=' + encodeURIComponent(file))
      let text: string = now.text
      if (view === 'original') { const vs = await api<Version[]>('GET', '/history'); const o = vs.length ? await api('GET', `/history/${vs.at(-1)!.rev}?path=${encodeURIComponent(file)}`) : null; text = o?.text ?? text }
      if (view === 'final') {
        const all = lookRef.current.marks.flatMap(k => { const t = threads.find(x => x.id === k.id), r = t && shownReply(t); return t?.status === 'open' && fits(text, r, t) ? placeAll(text, r!.edits, t.from)! : [] }).sort((a, b) => b.from - a.from)
        let edge = Infinity
        for (const e of all) if (e.to <= edge) { text = text.slice(0, e.from) + e.new + text.slice(e.to); edge = e.from }
      }
      if (gone) return
      base.current = now.hash; dirty.current = false; setSource(now.text)
      const quiet: Look = { ctx: lookRef.current.ctx, marks: [], edits: [], near: 0 }
      m = ms.current = new Manuscript(host.current!, text, view === 'changes' ? lookRef.current : quiet, {
        select: r => { if (r && !r.box) begin(r); else setPending(r) },
        change: changed,
        pick: id => { if (id !== 'new' && live.current.active !== id) openThread(id, false) },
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
    if (f === live.current.file && live.current.view === 'changes') { if (ms.current) then?.(ms.current); else jump.current = then ?? null; return }
    if (dirty.current) await save()
    jump.current = then ?? null; setFile(f); setView('changes')
  }
  /** The editor with this file open. */
  const atFile = (f: string) => new Promise<Manuscript>(ok => void goFile(f, ok))
  const place = (m: Manuscript, t: Thread) => m.anchors().find(a => a.id === t.id)?.from ?? t.from
  const openThread = (id: string, scroll = true) => {
    const t = threadsRef.current.find(x => x.id === id); if (!t) return
    setEditing(false)
    if (t.whole) { setSide('chat'); setChat(id); return }
    setSide('comments'); setActive(id); setTab(tabOf(t))
    void goFile(t.file, scroll ? m => m.show(place(m, t)) : undefined)
    requestAnimationFrame(() => { if (!document.activeElement?.closest('.foot2')) document.getElementById('opened')?.focus({ preventScroll: true }) })
  }
  const begin = (r: { from: number; to: number }) => { setComposing({ file: live.current.file, from: r.from, to: r.to }); setPending(null); ms.current?.clearSelection() }
  const threadsRef = useRef(threads); threadsRef.current = threads
  const switchView = async (v: View) => { if (v === view) return; if (dirty.current) await save(); setView(v) }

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
  /** On to the next comment that is ready to decide. */
  const next = (from: Thread) => {
    if (live.current.active !== from.id) return
    const ready = threadsRef.current.filter(t => !t.whole && t.status === 'open' && t.id !== from.id && !isBusy(t) && answers(t) > 0)
    const n = ready.find(t => project.files.indexOf(t.file) > project.files.indexOf(from.file) || (t.file === from.file && t.from >= from.from)) ?? ready[0]
    if (n && tab === 'open') openThread(n.id); else setActive('')
  }
  const accept = async (t: Thread, edits: Edit[]) => {
    const m = await atFile(t.file)
    // A comment made a moment ago is not in the editor yet, and its passage has to follow the change.
    if (!m.anchors().some(a => a.id === t.id)) m.look({ ...lookRef.current, marks: [...lookRef.current.marks, { id: t.id, from: t.from, to: t.to, quote: t.quote, on: false, quiet: true }] })
    const done = m.apply(edits, place(m, t))
    if (!done) { say('The text has changed, so this suggestion no longer fits'); return }
    const now: Thread = { ...t, status: 'accepted', applied: done }
    setEditing(false); put(now); await patch(t, { status: 'accepted', applied: done })
    if (await save('Accepted: ' + lastRound(t).ask)) say('Accepted and saved', () => void reopen(threadsRef.current.find(x => x.id === t.id) ?? now))
    next(t)
  }
  const reopen = async (t: Thread) => {
    let back = true
    if (t.status === 'accepted') {
      const m = await atFile(t.file)
      back = !!(t.applied.every(e => e.new) && m.apply(t.applied.map(e => ({ old: e.new, new: e.old })), place(m, t)))
      if (back) await save('Undid: ' + lastRound(t).ask)
    }
    await patch(t, { status: 'open', applied: [] }); setTab('open'); setSide('comments'); setActive(t.id)
    if (!back) say('Reopened. The accepted text was edited since, so it was left as it is')
  }
  const status = (t: Thread, s: Status) => {
    setEditing(false); put({ ...t, status: s }); void patch(t, { status: s })
    if (s === 'open') { setTab('open'); setActive(t.id); return }
    say(s === 'later' ? 'Put off for later' : 'Closed', () => status(threadsRef.current.find(x => x.id === t.id) ?? t, 'open')); next(t)
  }
  const saveFirst = async () => !dirty.current || save()
  const act: Actions = {
    accept: (t, edits) => void accept(t, edits).catch(failed), reopen: t => void reopen(t).catch(failed), status,
    open: id => openThread(id),
    back: () => { setActive(''); setEditing(false) },
    move: by => { const l = comments.filter(t => TABS[tab].includes(t.status)), n = l[l.findIndex(t => t.id === active) + by]; if (n) openThread(n.id) },
    show: t => void goFile(t.file, m => m.show(place(m, t))),
    tab: t => { setTab(t); setEditing(false) },
    chat: setChat,
    select: (t, reply) => { put({ ...t, selected: reply }); void patch(t, { selected: reply }) },
    again: t => { void saveFirst().then(() => api<Thread>('POST', `/threads/${t.id}/messages`, { again: true, picks })).then(put).catch(failed) },
    stop: t => { void api<Thread>('POST', `/threads/${t.id}/stop`).then(put).catch(failed) },
    remove: t => { void api('DELETE', `/threads/${t.id}`).then(() => (t.whole ? setChat('') : setActive(''))).catch(failed) },
    reply: async (t, text) => {
      try {
        if (!(await saveFirst())) return false
        const x = await api<Thread>('POST', t ? `/threads/${t.id}/messages` : '/threads', t ? { text, picks } : { whole: true, text, picks })
        put(x)
        // Out of the box, so A, E, R and L work on the answer.
        if (x.whole) setChat(x.id); else { setTab('open'); (document.activeElement as HTMLElement | null)?.blur() }
        return true
      } catch (e) { failed(e); return false }
    },
    take: async (t, reply, index, now) => {
      try {
        if (!(await saveFirst())) return
        const r = await api<{ thread: Thread; made: Thread[]; lost: number }>('POST', `/threads/${t.id}/split`, { reply, index })
        setSeen(s => ({ ...s, ...Object.fromEntries(r.made.map(x => [x.id, answers(x)])) }))
        put(r.thread); r.made.forEach(put); threadsRef.current = [...threadsRef.current.filter(x => !r.made.some(y => y.id === x.id)), ...r.made]
        if (now) return void (await accept(r.made[0], r.made[0].rounds[0].replies[0].edits))
        const start = [...r.made].sort((a, b) => project.files.indexOf(a.file) - project.files.indexOf(b.file) || a.from - b.from)[0]
        if (r.lost) say(`${r.lost} no longer ${r.lost === 1 ? 'fits' : 'fit'} the text and ${r.lost === 1 ? 'was' : 'were'} left out`)
        if (start) openThread(start.id)
      } catch (e) { failed(e) }
    },
    sendDrafts: () => { void saveFirst().then(() => api('POST', '/drafts', { picks })).catch(failed) },
  }
  const comment = async (draft: boolean) => {
    if (!composing) return false
    try {
      if (!(await saveFirst())) return false
      const at = ms.current?.anchors().find(a => a.id === 'new') ?? composing
      const t = await api<Thread>('POST', '/threads', { file: composing.file, from: at.from, to: at.to, text: drafts.new, picks, draft })
      put(t); setComposing(null)
      if (side === 'chat' || active) say(draft ? 'Comment kept' : 'Comment sent. Its answer will show under Comments'); else setTab('open')
      return true
    } catch (e) { failed(e); return false }
  }

  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = e => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); void save('Saved by hand').then(ok => ok && say('Version saved')); return }
    if ((e.metaKey || e.ctrlKey) && e.altKey && e.code === 'KeyM') { e.preventDefault(); if (pending && view === 'changes') begin(pending); return }
    if (e.key === 'Escape' && !past) { const el = e.target as HTMLElement; if (!typing(el)) { if (editing) setEditing(false); else if (side === 'comments') setActive('') } else if (el.closest('.panel')) { el.blur() } return }
    if (typing(e.target) || side === 'chat' || e.metaKey || e.ctrlKey || e.altKey || past) return
    if (e.key === 'j') { e.preventDefault(); act.move(1) }
    if (e.key === 'k') { e.preventDefault(); act.move(-1) }
    const t = current; if (!t || (t.status !== 'open' && t.status !== 'later')) return
    const r = shownReply(t), ok = source !== null && fits(source, r, t), rs = lastRound(t).replies, busy = rs.some(a => a.state === 'running' || a.state === 'waiting')
    if (e.key === 'a' && ok && !editing) { e.preventDefault(); act.accept(t, r!.edits) }
    if (e.key === 'e' && ok) { e.preventDefault(); setEditing(true) }
    if (e.key === 'r' && !busy) { e.preventDefault(); act.status(t, 'rejected') }
    if (e.key === 'l' && !busy && t.status === 'open') { e.preventDefault(); act.status(t, 'later') }
    if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && rs.length > 1) { e.preventDefault(); const n = rs.findIndex(a => a.id === t.selected); act.select(t, rs[(n + (e.key === 'ArrowRight' ? 1 : -1) + rs.length) % rs.length].id) }
  }
  useEffect(() => { const f = (e: KeyboardEvent) => keys.current(e); addEventListener('keydown', f); return () => removeEventListener('keydown', f) }, [])

  const bringIn = async (f: File | undefined) => {
    if (!f) return
    try {
      let data: unknown
      try { data = JSON.parse(await f.text()) } catch { throw new Error('This is not a comments file from a review copy') }
      if (dirty.current && !(await save())) return
      const r = await api<{ by: string; threads: Thread[]; old: number; lost: number }>('POST', '/comments', data)
      r.threads.forEach(put); setSide('comments'); setActive(''); setTab('open')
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
    return h.level === 1 ? comments.filter(t => t.file === h.file && t.status === 'open' && t.from >= h.from && (!nx || t.from < nx.from)).length : 0
  }
  const pop = pending?.box, quote = composing && composing.file === file && view === 'changes' && source !== null ? composing : null
  const get = async (k: string) => { if (await saveFirst()) location.href = 'api/export/' + k }
  const drag = (e: React.PointerEvent) => {
    e.preventDefault(); const from = e.clientX, was = width, go = (x: PointerEvent) => setWidth(clamp(was + from - x.clientX))
    const end = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', end); document.body.classList.remove('dragging') }
    document.body.classList.add('dragging'); addEventListener('pointermove', go); addEventListener('pointerup', end)
  }
  useEffect(() => remember('panel', width), [width])
  const papers = <a className="btn" href="../../" onClick={e => { if (dirty.current) { e.preventDefault(); void save().then(ok => { if (ok) location.href = '../../' }) } }}><ChevronLeft />Papers</a>
  const toggle = <button className="btn icon" aria-label="Sidebar" title="Sidebar" aria-pressed={showOutline} onClick={() => setOutline(!showOutline)}><PanelLeft /></button>

  return (
    <div className={'app' + (showOutline ? ' with-outline' : '') + (showPdf ? ' with-pdf' : '')} style={{ '--panel': width + 'px' } as React.CSSProperties}>
      {showOutline && <nav className="side" aria-label="Outline">
        <div className="top">{papers}<span className="gap" />{toggle}</div>
        <h1 title={project.name}>{project.name}</h1>
        <div className="outline">{outline.map((h, i) => <button key={h.file + h.from} className={'lv' + h.level} onClick={() => void goFile(h.file, m => m.show(h.from, 'start'))}>{h.number && <span className="n">{h.number}</span>}<span dangerouslySetInnerHTML={{ __html: h.html }} />{count(h, i) > 0 && <i>{count(h, i)}</i>}</button>)}</div>
        <details className="rules">
          <summary><ChevronRight />Writing rules<span className="n">{rules.length}</span></summary>
          <p>Sent with every question.</p>
          <ul>{rules.map((r, i) => <li key={r + i}>{r}<button aria-label={'Remove rule: ' + r} onClick={() => setRules(rules.filter((_, k) => k !== i))}><X /></button></li>)}</ul>
          <form onSubmit={e => { e.preventDefault(); const i = e.currentTarget.elements.namedItem('rule') as HTMLInputElement; if (i.value.trim()) { setRules([...rules, i.value.trim()]); i.value = '' } }}><Plus /><input name="rule" aria-label="New writing rule" placeholder="Add a rule" autoComplete="off" /></form>
        </details>
      </nav>}

      <header>
        {!showOutline && <>{toggle}{papers}</>}
        {project.files.length > 1 ? <span className="files"><FileText /><select aria-label="File" value={file} onChange={e => void goFile(e.target.value)}>{project.files.map(f => <option key={f}>{f}</option>)}</select><ChevronDown /></span> : <span className="files"><FileText />{showOutline ? file : project.name}</span>}
        <span className={'saved ' + saved} role="status">{saved === 'saved' ? 'Saved' : saved === 'saving' ? 'Saving' : 'Not saved'}</span>
        <span className="gap" />
        <div className="seg" role="group" aria-label="Show the text">
          {(['changes', 'final', 'original'] as View[]).map(v => <button key={v} aria-pressed={view === v} onClick={() => void switchView(v)} title={{ changes: 'Your text, with suggestions marked', final: 'As it would read with every open suggestion accepted', original: 'As it was when you first opened it here' }[v]}>{v[0].toUpperCase() + v.slice(1)}</button>)}
        </div>
        <button className="btn line" title="The compiled PDF beside the text" aria-pressed={showPdf} onClick={togglePdf}><BookOpenCheck />PDF</button>
        <button className="btn line" title="Earlier versions" onClick={() => void saveFirst().then(() => setPast(true))}><Past />History</button>
        <Menu label="Share or export" className="line" width={270} button={<><Share />Share</>}>{close => <>
          <button onClick={() => { close(); void get('latex') }}><FileArchive />LaTeX folder<small>.zip</small></button>
          <button onClick={() => { close(); void get('pdf') }}><FileDown />PDF<small>.pdf</small></button>
          <button onClick={() => { close(); void get('comments') }}><Sheet />Comments and decisions<small>.md</small></button>
          <p>With a collaborator</p>
          <button title="The whole paper in one file. They comment in their browser and send you a file back." onClick={() => { close(); say('Preparing the review copy'); void get('review') }}><MessagesSquare />Review copy to send<small>.html</small></button>
          <button onClick={() => { close(); picker.current?.click() }}><FileInput />Import their comments<small>.json</small></button>
        </>}</Menu>
        <input ref={picker} type="file" accept=".json,application/json" hidden onChange={e => { void bringIn(e.target.files?.[0]); e.target.value = '' }} />
      </header>

      <main className={'doc view-' + view}>
        {state.notice && <div className="notice"><span>{state.notice}</span><button className="btn icon" aria-label="Dismiss" onClick={() => { setState(s => ({ ...s, notice: '' })); void api('DELETE', '/notice').catch(failed) }}><X /></button></div>}
        {conflict && <div className="notice warn" role="alert"><span>{file} changed on disk while you were typing.</span><button className="btn line small" onClick={() => { base.current = conflict.hash; setConflict(null); void save() }}>Keep my version</button><button className="btn line small" onClick={() => { base.current = conflict.hash; ms.current?.replace(conflict.text); setSource(conflict.text); dirty.current = false; setSaved('saved'); setConflict(null) }}>Load the one on disk</button></div>}
        {view !== 'changes' && <div className="notice"><span>{view === 'final' ? 'How the paper reads with every open suggestion accepted. Nothing here is saved.' : 'The paper as it was when you first opened it in Galley.'}</span><button className="btn line small" onClick={() => void switchView('changes')}>Back to editing</button></div>}
        <div className="host" ref={host} />
        {source === null && <p className="empty">Opening {file}</p>}
      </main>
      {pop && view === 'changes' && <div className="pop" style={{ left: Math.max(8, Math.min(pop.left - 60, innerWidth - 320)), top: Math.min(pop.bottom + 6, innerHeight - 60) }}>
        <button title={`Comment (${CTRL} Alt M)`} onMouseDown={e => { e.preventDefault(); begin(pending!) }}><MessageSquarePlus />Comment</button>
        {ms.current?.hides(pending!.from, pending!.to) && <button onMouseDown={e => { e.preventDefault(); ms.current?.source(pending!.from, pending!.to) }}><Code />Edit LaTeX</button>}
        {showPdf && <button onMouseDown={e => { e.preventDefault(); void showInPdf(pending!.from) }}><BookOpenCheck />Show in PDF</button>}
      </div>}
      {quote && <Compose place={() => { const a = ms.current?.anchors().find(x => x.id === 'new') ?? quote; return ms.current?.box(a.from, a.to) ?? null }} quote={source!.slice(quote.from, quote.to)} ctx={ctx}
        text={drafts.new ?? ''} setText={s => write('new', s)} models={models} picks={picks} setPicks={setPicks} send={() => comment(false)} keep={() => comment(true)} onClose={discard => { setComposing(null); if (discard) write('new', '') }} />}

      {showPdf && <Pdf build={build} busy={building} spot={spot} onRebuild={() => void compile()} onSource={(f, l) => void goFile(f, m => { const at = m.posOfLine(l); m.show(at) })} />}
      <div className="grip" role="separator" aria-orientation="vertical" aria-label="Panel width" aria-valuenow={width} aria-valuemin={320} aria-valuemax={640} tabIndex={0} onPointerDown={drag} onDoubleClick={() => setWidth(400)} onKeyDown={e => { const d = e.key === 'ArrowLeft' ? 20 : e.key === 'ArrowRight' ? -20 : 0; if (d) { e.preventDefault(); e.stopPropagation(); setWidth(w => clamp(w + d)) } }} />
      <Panel {...{ side, setSide, comments, chats, fresh, tab, active, chat, ctx, source: source ?? '', file, editing, setEditing, models, picks, setPicks, act, drafts, write }} />
      {past && <History files={project.files} ctx={ctx} onClose={() => setPast(false)} onRestored={() => { setPast(false); say('Version restored') }} onError={failed} />}
      <div className={'toast' + (toast ? ' show' : '')} role="status">{toast?.text}{toast?.undo && <button onClick={() => { const u = toast.undo!; setToast(null); u() }}>Undo</button>}</div>
    </div>
  )
}
const clamp = (w: number) => Math.round(Math.max(320, Math.min(640, w, innerWidth * .5)))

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
