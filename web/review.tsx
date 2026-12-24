import 'katex/dist/katex.min.css'
import { Download, MessageSquarePlus, Pencil, Trash2 } from 'lucide-react'
import { StrictMode, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { scan } from '../shared/latex.ts'
import type { Comments, Review } from '../shared/types.ts'
import { remember, remembered } from './api.ts'
import { Compose } from './Compose.tsx'
import { Composer } from './Composer.tsx'
import { Manuscript, type Look } from './editor.ts'
import { Tex } from './Rich.tsx'
import './style.css'

const paper: Review = JSON.parse(document.getElementById('paper')!.textContent!)
const KEY = `review.${paper.id}.${paper.at}`
type Note = { id: string; from: number; to: number; text: string; at: number }

function App() {
  const [notes, setNotes] = useState<Note[]>(() => remembered(KEY, []))
  const [by, setBy] = useState(() => remembered('reviewer', ''))
  const [saved, setSaved] = useState(() => remembered(KEY + '.saved', ''))
  const [pending, setPending] = useState<{ from: number; to: number; box: DOMRect | null } | null>(null)
  const [composing, setComposing] = useState<{ from: number; to: number } | null>(null)
  const [active, setActive] = useState(''), [text, setText] = useState(''), [editing, setEditing] = useState(false), [edited, setEdited] = useState(''), [asking, setAsking] = useState(false)
  const host = useRef<HTMLDivElement>(null), ms = useRef<Manuscript | null>(null), list = useRef<HTMLDivElement>(null), name = useRef<HTMLInputElement>(null)
  const heads = useMemo(() => scan(paper.text, paper.ctx).heads, [])
  const sorted = useMemo(() => [...notes].sort((a, b) => a.from - b.from), [notes])
  const stamp = JSON.stringify([by.trim(), notes]), unsaved = notes.length > 0 && stamp !== saved

  const look: Look = { ctx: paper.ctx, edits: [], near: 0, marks: [...notes, ...(composing ? [{ id: 'new', ...composing }] : [])].map(n => ({ id: n.id, from: n.from, to: n.to, quote: '', on: n.id === active || n.id === 'new', quiet: false })) }
  useEffect(() => {
    const m = ms.current = new Manuscript(host.current!, paper.text, look, {
      select: r => { if (r && !r.box) begin(r); else setPending(r) },
      change: () => {}, openFile: () => {}, pick: id => { if (id === 'new') return; setActive(id); setEditing(false); requestAnimationFrame(() => list.current?.querySelector('.open')?.scrollIntoView({ block: 'nearest' })) },
    }, 'review')
    return () => { m.destroy(); ms.current = null }
  }, [])
  useEffect(() => { ms.current?.look(look) }, [notes, active, composing])
  useEffect(() => { remember(KEY, notes) }, [notes])
  useEffect(() => { remember('reviewer', by) }, [by])
  useEffect(() => { if (!unsaved) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f) }, [unsaved])

  const begin = (r: { from: number; to: number }) => { setComposing({ from: r.from, to: r.to }); setPending(null); ms.current?.clearSelection() }
  const add = async () => {
    if (!composing || !text.trim()) return false
    const n = { id: crypto.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2)}`, ...composing, text: text.trim(), at: Date.now() }
    setNotes([...notes, n]); setActive(n.id); setEditing(false); setComposing(null); return true
  }
  const save = () => {
    if (!by.trim()) { setAsking(true); name.current?.focus(); return }
    const comments = sorted.map(n => {
      const p = paper.parts.findLast(x => x.at <= n.from)!, from = n.from - p.at + p.from, to = Math.min(n.to - p.at, p.length) + p.from
      return { id: n.id, file: p.file, from, to, quote: paper.text.slice(n.from, Math.min(n.to, p.at + p.length)), text: n.text, at: n.at }
    })
    const data: Comments = { galley: 'comments', paper: paper.name, by: by.trim(), comments }
    const a = document.createElement('a'), clean = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '-')
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' }))
    a.download = `comments-${clean(by.trim())}-${clean(paper.name)}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
    setSaved(stamp); remember(KEY + '.saved', stamp); setAsking(false)
  }
  const go = (n: Note) => { setActive(n.id); setEditing(false); ms.current?.show(n.from) }
  const pop = pending?.box

  const said = (n: { from: number; to: number }) => paper.text.slice(n.from, n.to)

  return (
    <div className="app with-outline review">
      <nav className="side" aria-label="Outline"><div className="top"><span className="dim" style={{ padding: '0 10px' }}>Review copy</span></div><h1>{paper.name}</h1>
        <div className="outline">{heads.map(h => <button key={h.from} className={'lv' + h.level} onClick={() => ms.current?.show(h.from, 'start')}>{h.number && <span className="n">{h.number}</span>}<span dangerouslySetInnerHTML={{ __html: h.html }} /></button>)}</div>
      </nav>
      <header>
        <span className="files">{paper.name}</span><span className="dim">{new Date(paper.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span><span className="gap" />
        <input ref={name} className={'name' + (asking && !by.trim() ? ' missing' : '')} value={by} onChange={e => setBy(e.target.value)} placeholder="Your name" aria-label="Your name" autoComplete="name" />
        <button className="btn main" disabled={!notes.length} onClick={save}><Download />Save comments</button>
      </header>
      <main className="doc"><div className="host" ref={host} /></main>
      {pop && <div className="pop" style={{ left: Math.max(8, Math.min(pop.left - 40, innerWidth - 140)), top: Math.min(pop.bottom + 6, innerHeight - 60) }}><button onMouseDown={e => { e.preventDefault(); begin(pending) }}><MessageSquarePlus />Comment</button></div>}
      {composing && <Compose place={() => ms.current?.box(composing.from, composing.to) ?? null} quote={said(composing)} ctx={paper.ctx} text={text} setText={setText} send={add} placeholder="Write your comment" onClose={discard => { setComposing(null); if (discard) setText('') }} />}
      <aside className="panel" aria-label="Comments">
        <div className="sides"><button aria-selected="true" role="tab">Comments{notes.length > 0 && <span className="n">{notes.length}</span>}</button></div>
        <div className="list" ref={list}>
          {sorted.map(n => (n.id === active
            ? <section key={n.id} className="open"><button className="quote" title="Show it in the text" onClick={() => ms.current?.show(n.from)}><Tex tex={said(n)} ctx={paper.ctx} /></button>
              {editing ? <Composer focus label="Edit your comment" placeholder="Write your comment" text={edited} setText={setEdited} send={async () => { setNotes(notes.map(x => (x === n ? { ...n, text: edited.trim() } : x))); setEditing(false); return true }} />
                : <><p className="say">{n.text}</p><div className="acts"><button className="btn line small" onClick={() => { setEdited(n.text); setEditing(true) }}><Pencil />Edit</button><button className="btn small" onClick={() => setNotes(notes.filter(x => x !== n))}><Trash2 />Delete</button></div></>}</section>
            : <button key={n.id} className="row" onClick={() => go(n)}><span className="body"><span className="c">{n.text}</span><Tex className="q" tex={said(n)} ctx={paper.ctx} /></span></button>))}
          {!notes.length && <div className="empty"><MessageSquarePlus /><b>Select text to comment on it</b>When you finish, press Save comments and send the file back to the author.</div>}
        </div>
        {asking && !by.trim() ? <div className="strip" role="alert"><span>Write your name at the top first, so the author knows who commented.</span></div>
          : notes.length > 0 && <div className="strip" role="status"><span>{unsaved ? 'Press Save comments when you finish.' : 'Saved to your downloads. Send that file to the author.'}</span></div>}
      </aside>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
