import 'katex/dist/katex.min.css'
import { StrictMode, useEffect, useMemo, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { render, scan } from '../shared/latex.ts'
import type { Comments, Review } from '../shared/types.ts'
import { CTRL, remember, remembered } from './api.ts'
import { Manuscript, type Look } from './editor.ts'
import './style.css'

const paper: Review = JSON.parse(document.getElementById('paper')!.textContent!)
const KEY = `review.${paper.id}.${paper.at}`
type Note = { id: string; from: number; to: number; text: string; at: number }

function App() {
  const [notes, setNotes] = useState<Note[]>(() => remembered(KEY, []))
  const [by, setBy] = useState(() => remembered('reviewer', ''))
  const [saved, setSaved] = useState(() => remembered(KEY + '.saved', ''))
  const [pending, setPending] = useState<{ from: number; to: number; box: DOMRect | null } | null>(null)
  const [active, setActive] = useState(''), [text, setText] = useState(''), [editing, setEditing] = useState(''), [asking, setAsking] = useState(false)
  const host = useRef<HTMLDivElement>(null), ms = useRef<Manuscript | null>(null), box = useRef<HTMLTextAreaElement>(null), list = useRef<HTMLDivElement>(null), name = useRef<HTMLInputElement>(null)
  const heads = useMemo(() => scan(paper.text, paper.ctx).heads, [])
  const sorted = useMemo(() => [...notes].sort((a, b) => a.from - b.from), [notes])
  const stamp = JSON.stringify([by.trim(), notes]), unsaved = notes.length > 0 && stamp !== saved

  const look: Look = { ctx: paper.ctx, edits: [], near: 0, marks: notes.map(n => ({ id: n.id, from: n.from, to: n.to, quote: '', on: n.id === active, quiet: false })) }
  useEffect(() => {
    const m = ms.current = new Manuscript(host.current!, paper.text, look, {
      select: r => { setPending(r); if (r) { setEditing(''); if (!r.box) box.current?.focus() } },
      change: () => {}, openFile: () => {}, pick: id => { setActive(id); requestAnimationFrame(() => list.current?.querySelector('.open')?.scrollIntoView({ block: 'nearest' })) },
    }, 'review')
    return () => { m.destroy(); ms.current = null }
  }, [])
  useEffect(() => { ms.current?.look(look) }, [notes, active])
  useEffect(() => { remember(KEY, notes) }, [notes])
  useEffect(() => { remember('reviewer', by) }, [by])
  useEffect(() => { if (!unsaved) return; const f = (e: BeforeUnloadEvent) => e.preventDefault(); addEventListener('beforeunload', f); return () => removeEventListener('beforeunload', f) }, [unsaved])

  const quote = (n: { from: number; to: number }) => <span className="quote" dangerouslySetInnerHTML={{ __html: render(paper.text.slice(n.from, n.to), paper.ctx) }} />
  const done = () => {
    const t = text.trim(); if (!t) return
    if (editing) { setNotes(notes.map(n => (n.id === editing ? { ...n, text: t } : n))); setActive(editing) }
    else if (pending) { const n = { id: crypto.randomUUID?.() ?? `c-${Date.now()}-${Math.random().toString(36).slice(2)}`, from: pending.from, to: pending.to, text: t, at: Date.now() }; setNotes([...notes, n]); setActive(n.id) }
    else return
    setText(''); setEditing(''); setPending(null); ms.current?.clearSelection(); box.current?.blur()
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
  const go = (n: Note) => { setActive(n.id); ms.current?.show(n.from) }
  const pop = pending?.box

  return (
    <div className="app with-outline review">
      <header>
        <span className="file">{paper.name}</span><span className="dim">Review copy, {new Date(paper.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</span><span className="gap" />
        <input ref={name} className={'name' + (asking && !by.trim() ? ' missing' : '')} value={by} onChange={e => setBy(e.target.value)} placeholder="Your name" aria-label="Your name" autoComplete="name" />
        <button className="btn main" disabled={!notes.length} onClick={save}>Save comments</button>
      </header>
      <nav className="outline" aria-label="Outline">{heads.map(h => <button key={h.from} className={'lv' + h.level} onClick={() => ms.current?.show(h.from, 'start')}>{h.number && <span className="n">{h.number}</span>}<span dangerouslySetInnerHTML={{ __html: h.html }} /></button>)}</nav>
      <main className="doc"><div className="host" ref={host} /></main>
      {pop && <div className="pop" style={{ left: Math.max(8, Math.min(pop.left - 40, innerWidth - 120)), top: Math.min(pop.bottom + 6, innerHeight - 60) }}><button onMouseDown={e => { e.preventDefault(); box.current?.focus() }}>Comment</button></div>}
      <aside className="panel" aria-label="Comments">
        <div className="list" ref={list}>
          {sorted.map(n => (n.id === active
            ? <section key={n.id} className="open">{quote(n)}<p className="say">{n.text}</p><div className="acts"><button className="btn line" onClick={() => { setPending(null); setEditing(n.id); setText(n.text); box.current?.focus() }}>Edit</button><button className="btn" onClick={() => { setNotes(notes.filter(x => x !== n)); if (editing === n.id) { setEditing(''); setText('') } }}>Delete</button></div></section>
            : <button key={n.id} className="row" onClick={() => go(n)}><span className="q" dangerouslySetInnerHTML={{ __html: render(paper.text.slice(n.from, n.to), paper.ctx) }} /><span className="c">{n.text}</span></button>))}
          {!notes.length && <p className="empty">Select text in the paper and write a comment. When you finish, press Save comments and send the file back to the author.</p>}
        </div>
        {asking && !by.trim() && <div className="drafts" role="alert"><span>Write your name at the top first, so the author knows who commented.</span></div>}
        {notes.length > 0 && !(asking && !by.trim()) && <div className="drafts" role="status"><span>{unsaved ? `${notes.length} ${notes.length === 1 ? 'comment' : 'comments'}. Press Save comments when you finish.` : 'Saved to your downloads. Send that file to the author.'}</span></div>}
        <div className="composer">
          {(pending || editing) && <div className="target"><span>{editing ? 'Edit your comment' : 'New comment on'}</span>{pending && !editing ? <span className="q" dangerouslySetInnerHTML={{ __html: render(paper.text.slice(pending.from, pending.to), paper.ctx) }} /> : <span className="q" />}<button className="btn" onClick={() => { setPending(null); setEditing(''); setText(''); ms.current?.clearSelection() }}>Cancel</button></div>}
          <div className="box">
            <textarea ref={box} value={text} onChange={e => setText(e.target.value)} aria-label="Comment" placeholder={pending || editing ? 'Write your comment' : 'Select text in the paper to comment on it'} onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); done() } }} />
            <div className="bar"><span className="gap" /><button className="btn main" disabled={!text.trim() || !(pending || editing)} onClick={done}>{editing ? 'Update' : 'Add'} <kbd>{CTRL} ↵</kbd></button></div>
          </div>
        </div>
      </aside>
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>)
