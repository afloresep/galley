import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { placeAll } from '../shared/edits.ts'
import { render } from '../shared/latex.ts'
import { CTRL } from './api.ts'
import { LOGO } from './logos.ts'
import type { Context, Edit, Model, Pick, Reply, Status, Thread } from '../shared/types.ts'

export type Tab = 'open' | 'later' | 'done'
export const TABS: Record<Tab, Status[]> = { open: ['draft', 'open'], later: ['later'], done: ['accepted', 'rejected'] }
const NAMES: Record<Tab, string> = { open: 'Open', later: 'Later', done: 'Done' }

export const lastRound = (t: Thread) => t.rounds[t.rounds.length - 1]
export const shownReply = (t: Thread): Reply | undefined => t.rounds.flatMap(r => r.replies).find(a => a.id === t.selected)
const isHeld = (t: Thread) => t.rounds.some(r => r.replies.some(a => a.state === 'waiting'))
export const fits = (source: string, r: Reply | undefined, t: Thread) => !!r && r.state === 'done' && r.edits.length > 0 && !!placeAll(source, r.edits, t.from)

const Html = ({ tex, ctx, className }: { tex: string; ctx: Context; className?: string }) => <span className={className} dangerouslySetInnerHTML={{ __html: render(tex, ctx) }} />
export const Glyph = ({ provider }: { provider: string }) => {
  const id = useId()
  return (
    <svg className={'glyph ' + provider} viewBox="0 0 24 24" aria-hidden="true">
      {provider === 'gemini' && <linearGradient id={id} x1="0" y1="1" x2="1" y2="0"><stop offset=".1" stopColor="#3f86f6" /><stop offset=".6" stopColor="#8f7be8" /><stop offset="1" stopColor="#e0708a" /></linearGradient>}
      <path d={LOGO[provider]} fill={provider === 'gemini' ? `url(#${id})` : undefined} />
    </svg>
  )
}
const provider = (r: Reply) => r.model.split(':')[0]

export type Actions = {
  open: (id: string) => void
  tab: (t: Tab) => void
  select: (t: Thread, reply: string) => void
  accept: (t: Thread, edits: Edit[]) => void
  status: (t: Thread, s: Status) => void
  reopen: (t: Thread) => void
  again: (t: Thread) => void
  stop: (t: Thread) => void
  remove: (t: Thread) => void
  send: (text: string, draft: boolean) => Promise<boolean>
  sendDrafts: () => void
  forget: () => void
}

type Props = {
  threads: Thread[]; tab: Tab; active: string; ctx: Context; source: string; file: string; editing: boolean; setEditing: (v: boolean) => void
  pending: string; models: Model[]; picks: Pick[]; setPicks: (p: Pick[]) => void; act: Actions; composer: RefObject<HTMLTextAreaElement | null>
}

export function Panel(p: Props) {
  const list = p.threads.filter(t => TABS[p.tab].includes(t.status)), drafts = p.threads.filter(t => t.status === 'draft').length, held = p.threads.filter(isHeld).length
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => { box.current?.querySelector('.open')?.scrollIntoView({ block: 'nearest' }) }, [p.active, p.tab])
  return (
    <aside className="panel" aria-label="Comments">
      <div className="tabs" role="group" aria-label="Show comments">
        {(Object.keys(TABS) as Tab[]).map(k => <button key={k} aria-pressed={k === p.tab} onClick={() => p.act.tab(k)}>{NAMES[k]}<span>{p.threads.filter(t => TABS[k].includes(t.status)).length}</span></button>)}
      </div>
      <div className="list" ref={box}>
        {list.map(t => (t.id === p.active ? <Opened key={t.id} t={t} {...p} /> : <Row key={t.id} t={t} ctx={p.ctx} file={p.file} onOpen={() => p.act.open(t.id)} />))}
        {!list.length && <p className="empty">{p.tab === 'open' ? (p.threads.length ? 'Nothing left to decide.' : 'Select text in the paper to write your first comment.') : p.tab === 'later' ? 'Comments you put off appear here.' : 'Accepted and rejected suggestions appear here.'}</p>}
      </div>
      {held > 0 && <div className="drafts" role="status"><span>No internet. {held} {held === 1 ? 'comment is' : 'comments are'} saved and will be sent when it is back.</span></div>}
      {drafts > 0 && <div className="drafts"><span>{drafts} {drafts === 1 ? 'comment' : 'comments'} not sent</span><button className="btn line" onClick={p.act.sendDrafts}>Send all</button></div>}
      <Composer {...p} />
    </aside>
  )
}

function Row({ t, ctx, file, onOpen }: { t: Thread; ctx: Context; file: string; onOpen: () => void }) {
  const r = lastRound(t).replies, busy = r.filter(a => a.state === 'running'), edits = r.filter(a => a.edits.length)
  const meta = t.status === 'draft' ? 'Not sent' : isHeld(t) ? 'Waiting for internet' : t.status === 'accepted' ? `Accepted${shownReply(t) ? ' from ' + shownReply(t)!.label : ''}` : t.status === 'rejected' ? 'Closed without changes'
    : busy.length ? `${busy.map(a => a.label).join(', ')}: ${busy[0].activity.toLowerCase() || 'thinking'}` : edits.length ? `Suggestion from ${edits.map(a => a.label).join(', ')}` : r.length && r.every(a => a.state === 'error') ? 'No answer' : r.length ? 'Answered' : ''
  const by = lastRound(t).by
  return <button className="row" onClick={onOpen}><Html className="q" tex={t.about} ctx={ctx} /><span className="c">{by && <b>{by}: </b>}{lastRound(t).ask}</span><span className="m">{[meta, t.file !== file && t.file].filter(Boolean).join(' · ')}</span></button>
}

function Opened(p: Props & { t: Thread }) {
  const { t, act, ctx } = p, round = lastRound(t), replies = round.replies
  const r = replies.find(a => a.id === t.selected) ?? replies[0]
  const [compare, setCompare] = useState(false), [draft, setDraft] = useState<string[]>([])
  const undecided = t.status === 'open' || t.status === 'later'
  const usable = p.file === t.file && fits(p.source, r, t), options = replies.filter(a => fits(p.source, a, t))
  const held = isHeld(t), busy = held || replies.some(a => a.state === 'running')
  const { editing } = p
  useEffect(() => { if (editing && r) setDraft(r.edits.map(e => e.new)) }, [editing, r?.id])
  const accept = () => act.accept(t, editing ? r!.edits.map((e, i) => ({ old: e.old, new: draft[i] ?? e.new })) : r!.edits)

  return (
    <section className="open" id="opened" tabIndex={-1} aria-label="Comment">
      <Html className="quote" tex={t.about} ctx={ctx} />
      {t.rounds.slice(0, -1).map(x => { const a = x.replies.find(y => y.state === 'done'); return <div className="past" key={x.id}><p className="say">{x.by && <b>{x.by}: </b>}{x.ask}</p>{a && <p className="reply"><b>{a.label}</b> <Rich text={a.text} /></p>}</div> })}
      <p className="say">{round.by && <b>{round.by}: </b>}{round.ask}</p>

      {replies.length > 0 && !compare && <div className="models" role="group" aria-label="Answers">
        {replies.map(a => <button key={a.id} aria-pressed={a === r} onClick={() => { p.setEditing(false); act.select(t, a.id) }}><Glyph provider={provider(a)} />{a.label}{a.state === 'running' && <span className="pulse" aria-label="answering" />}</button>)}
        {undecided && options.length > 1 && <button onClick={() => { p.setEditing(false); setCompare(true) }}>Compare</button>}
      </div>}

      {compare && undecided ? <>
        {options.map(a => <div className="alt" key={a.id}><div className="who"><Glyph provider={provider(a)} />{a.label}<span className="gap" /><button className="btn line" onClick={() => { act.select(t, a.id); act.accept(t, a.edits) }}>Accept</button></div>{a.edits.map((e, i) => <NewText key={i} e={e} ctx={ctx} />)}</div>)}
        <button className="btn" onClick={() => setCompare(false)}>Show one at a time</button>
      </> : r && <>
        {r.state === 'running' && <p className="reply dim" role="status">{r.activity}</p>}
        {r.state === 'waiting' && <p className="reply dim" role="status">Saved. {r.label} will be asked when there is internet.</p>}
        {(r.state === 'done' || r.state === 'error') && <p className={'reply' + (r.state === 'error' ? ' bad' : '')}>{r.state === 'error' ? r.text : <Rich text={r.text} />}</p>}
        {r.read.length > 0 && r.state !== 'running' && <details className="src"><summary>Read {r.read.length} {r.read.length === 1 ? 'file' : 'files'} in {r.seconds} s</summary>{r.read.map(f => <div key={f}>{f}</div>)}</details>}
        {r.state === 'done' && r.edits.length > 0 && (editing ? r.edits.map((e, i) => <textarea key={i} className="edit" aria-label="Edit the suggestion" autoFocus={i === 0} value={draft[i] ?? e.new} onChange={x => setDraft(d => { const n = [...(d.length ? d : r.edits.map(y => y.new))]; n[i] = x.target.value; return n })} onKeyDown={x => { if (x.key === 'Enter' && (x.metaKey || x.ctrlKey)) { x.preventDefault(); accept() } if (x.key === 'Escape') p.setEditing(false) }} />)
          : t.status === 'accepted' ? null : r.edits.map((e, i) => <NewText key={i} e={e} ctx={ctx} />))}
        {undecided && r.state === 'done' && r.edits.length > 0 && !usable && p.file === t.file && <p className="reply dim">The text has changed since this suggestion, so it no longer fits. Ask again for a new one.</p>}
      </>}
      {round.by && !replies.length && t.from === t.to && <p className="reply dim">This passage has changed since {round.by} read it.</p>}

      <div className="acts">
        {undecided && usable && !compare && <><button className="btn main" onClick={accept}>Accept <kbd>{editing ? `${CTRL} ↵` : 'A'}</kbd></button>{!editing && <button className="btn line" onClick={() => p.setEditing(true)}>Edit <kbd>E</kbd></button>}</>}
        {undecided && !busy && <button className="btn line" onClick={() => act.status(t, 'rejected')}>{options.length ? 'Reject' : 'Resolve'} <kbd>R</kbd></button>}
        {t.status === 'open' && !busy && <button className="btn" onClick={() => act.status(t, 'later')}>Later <kbd>L</kbd></button>}
        {t.status === 'later' && <button className="btn" onClick={() => act.status(t, 'open')}>Move to open</button>}
        {busy && <button className="btn line" onClick={() => act.stop(t)}>{held ? 'Do not send' : 'Stop'}</button>}
        {undecided && !busy && <button className="btn" onClick={() => act.again(t)} title="Ask the models chosen below to answer this comment too">Ask {p.picks.map(k => p.models.find(m => m.id === k.model)?.label).filter(Boolean).join(', ') || 'again'}</button>}
        {(t.status === 'accepted' || t.status === 'rejected') && <button className="btn line" onClick={() => act.reopen(t)}>{t.status === 'accepted' ? 'Undo and reopen' : 'Reopen'}</button>}
        {t.status === 'draft' && <button className="btn main" onClick={() => act.again(t)}>Send</button>}
        {(t.status === 'draft' || t.status === 'rejected') && <button className="btn" onClick={() => act.remove(t)}>Delete</button>}
      </div>
    </section>
  )
}

/** Models write `code` and **bold** in their answers. */
const Rich = ({ text }: { text: string }) => <>{text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).map((s, i) => (i % 2 ? (s[0] === '`' ? <code key={i}>{s.slice(1, -1)}</code> : <b key={i}>{s.slice(2, -2)}</b>) : s))}</>

const NewText = ({ e, ctx }: { e: Edit; ctx: Context }) => (e.new ? <div className="newtext"><Html tex={e.new} ctx={ctx} /></div> : <div className="newtext"><del><Html tex={e.old} ctx={ctx} /></del></div>)

function Composer(p: Props) {
  const [text, setText] = useState(''), [menu, setMenu] = useState(false), [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const target = p.threads.find(t => t.id === p.active && TABS[p.tab].includes(t.status) && t.status !== 'draft')
  const fresh = !!p.pending
  const chosen = p.picks.map(k => p.models.find(m => m.id === k.model)).filter(m => !!m)
  const ready = !!text.trim() && (fresh || !!target) && !busy
  useEffect(() => {
    if (!menu) return
    const off = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setMenu(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(false) }
    addEventListener('mousedown', off); addEventListener('keydown', esc); return () => { removeEventListener('mousedown', off); removeEventListener('keydown', esc) }
  }, [menu])
  const go = async (draft: boolean) => { if (!ready) return; setBusy(true); if (await p.act.send(text, draft)) { setText(''); p.composer.current?.blur() } setBusy(false) } // leave the box, so A, E, R and L work on the answer
  const toggle = (id: string) => {
    const on = p.picks.some(k => k.model === id), effort = p.picks[0]?.effort ?? 'medium'
    if (on) { if (p.picks.length > 1) p.setPicks(p.picks.filter(k => k.model !== id)) } else p.setPicks([...p.picks, { model: id, effort }].slice(-3))
  }
  return (
    <div className="composer" ref={root}>
      {fresh && <div className="target"><span>New comment on</span><Html className="q" tex={p.pending} ctx={p.ctx} /><button className="btn" onClick={p.act.forget}>Cancel</button></div>}
      <div className="box">
        <textarea ref={p.composer} value={text} onChange={e => setText(e.target.value)} aria-label={fresh ? 'New comment' : 'Reply'} placeholder={fresh ? 'Ask a question or say what to change' : target ? 'Reply, or select text to start a comment' : 'Select text in the paper to start a comment'}
          onKeyDown={e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void go(false) } }} />
        <div className="bar">
          <button className="btn" aria-haspopup="true" aria-expanded={menu} onClick={() => setMenu(!menu)}>{chosen[0] ? <><Glyph provider={chosen[0].provider} />{chosen[0].label}{chosen.length > 1 && ` and ${chosen.length - 1} more`}</> : 'Choose a model'}<svg viewBox="0 0 16 16"><path d="m5 6.5 3 3 3-3" /></svg></button>
          <span className="gap" />
          {fresh && <button className="btn" disabled={!ready} onClick={() => void go(true)} title="Keep it here and send all comments together">Add</button>}
          <button className="btn main" disabled={!ready || !chosen.length} onClick={() => void go(false)}>Send</button>
        </div>
      </div>
      {menu && <div className="menu pick">
        <p>Pick up to three to compare</p>
        <div className="models-list">{p.models.map(m => { const on = p.picks.some(k => k.model === m.id); return <button key={m.id} aria-pressed={on} onClick={() => toggle(m.id)}><span className="tick">{on && <svg viewBox="0 0 16 16"><path d="m3 8.5 3.2 3L13 4.7" /></svg>}</span><Glyph provider={m.provider} />{m.label}<small>{m.plan}</small></button> })}</div>
        {!p.models.length && <p>No signed-in model found. Install and sign in to codex, claude or agy, then restart Galley.</p>}
        <div className="effort"><span>Thinking</span><div className="seg">{['low', 'medium', 'high'].map(e => <button key={e} aria-pressed={(p.picks[0]?.effort ?? 'medium') === e} onClick={() => p.setPicks(p.picks.map(k => ({ ...k, effort: e })))}>{e[0].toUpperCase() + e.slice(1)}</button>)}</div></div>
      </div>}
    </div>
  )
}
