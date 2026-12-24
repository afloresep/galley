import { ArrowDown, ArrowLeft, ArrowUp, Check, ChevronDown, CircleAlert, CircleCheck, CircleDashed, CircleSlash, Clock, CloudOff, LoaderCircle, MessageSquare, MessageSquarePlus, PencilLine, Plus, RotateCw, Square, Trash2, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { placeAll } from '../shared/edits.ts'
import type { Context, Edit, Model, Pick, Reply, Round, Status, Thread } from '../shared/types.ts'
import { CTRL } from './api.ts'
import { Composer, Glyph, Menu, ModelPicker } from './Composer.tsx'
import { diffHtml } from './editor.ts'
import { Rich, Tex } from './Rich.tsx'

export type Tab = 'open' | 'later' | 'done'
export const TABS: Record<Tab, Status[]> = { open: ['draft', 'open'], later: ['later'], done: ['accepted', 'rejected'] }
export const tabOf = (t: Thread) => (Object.keys(TABS) as Tab[]).find(k => TABS[k].includes(t.status))!
const NAMES: Record<Tab, string> = { open: 'Open', later: 'Later', done: 'Done' }

export const lastRound = (t: Thread) => t.rounds[t.rounds.length - 1]
export const shownReply = (t: Thread): Reply | undefined => t.rounds.flatMap(r => r.replies).find(a => a.id === t.selected)
export const answers = (t: Thread) => t.rounds.flatMap(r => r.replies).filter(a => a.state === 'done' || a.state === 'error').length
export const isBusy = (t: Thread) => lastRound(t).replies.some(a => a.state === 'running' || a.state === 'waiting')
const isHeld = (t: Thread) => t.rounds.some(r => r.replies.some(a => a.state === 'waiting'))
export const fits = (source: string, r: Reply | undefined, t: Thread) => !t.whole && !!r && r.state === 'done' && r.edits.length > 0 && !!placeAll(source, r.edits, t.from)
const provider = (r: Reply) => r.model.split(':')[0]
const plural = (n: number, one: string, many = one + 's') => `${n} ${n === 1 ? one : many}`

export type Actions = {
  open: (id: string) => void
  back: () => void
  move: (by: 1 | -1) => void
  show: (t: Thread) => void
  tab: (t: Tab) => void
  select: (t: Thread, reply: string) => void
  accept: (t: Thread, edits: Edit[]) => void
  status: (t: Thread, s: Status) => void
  reopen: (t: Thread) => void
  again: (t: Thread) => void
  stop: (t: Thread) => void
  remove: (t: Thread) => void
  /** Without a thread it starts a new chat. */
  reply: (t: Thread | undefined, text: string) => Promise<boolean>
  /** Turns one suggestion of a chat, or all of them, into comments on their passages. */
  take: (t: Thread, reply: string, index: number | undefined, accept: boolean) => Promise<void>
  chat: (id: string) => void
  sendDrafts: () => void
}

export type PanelProps = {
  side: 'comments' | 'chat'; setSide: (s: 'comments' | 'chat') => void
  comments: Thread[]; chats: Thread[]; fresh: Set<string>; tab: Tab; active: string; chat: string
  ctx: Context; source: string; file: string; editing: boolean; setEditing: (v: boolean) => void
  models: Model[]; picks: Pick[]; setPicks: (p: Pick[]) => void; act: Actions
  drafts: Record<string, string>; write: (key: string, text: string) => void
}

export function Panel(p: PanelProps) {
  const news = (l: Thread[]) => l.filter(t => p.fresh.has(t.id)).length, open = p.comments.filter(t => TABS.open.includes(t.status)).length
  const current = p.comments.find(t => t.id === p.active)
  const side = (k: 'comments' | 'chat', name: string, n: number, l: Thread[]) => <button role="tab" aria-selected={p.side === k} onClick={() => p.setSide(k)}>{name}{n > 0 && <span className="n">{n}</span>}{news(l) > 0 && <span className="dot" title={plural(news(l), 'new answer')} />}</button>
  return (
    <aside className="panel" aria-label="Comments and chat">
      <div className="sides" role="tablist" aria-label="Comments or chat">{side('comments', 'Comments', open, p.comments)}{side('chat', 'Chat', 0, p.chats)}</div>
      {p.side === 'chat' ? <Chat {...p} /> : current ? <Opened key={current.id} {...p} t={current} news={news(p.comments.filter(t => t !== current))} /> : <List {...p} />}
    </aside>
  )
}

// ---------- the list of comments ----------
function List(p: PanelProps) {
  const list = p.comments.filter(t => TABS[p.tab].includes(t.status)), drafts = p.comments.filter(t => t.status === 'draft').length, held = [...p.comments, ...p.chats].filter(isHeld).length
  return <>
    <div className="subbar" role="group" aria-label="Show comments">
      {(Object.keys(TABS) as Tab[]).map(k => <button key={k} className="btn small" aria-pressed={k === p.tab} onClick={() => p.act.tab(k)}>{NAMES[k]}<span className="n">{p.comments.filter(t => TABS[k].includes(t.status)).length}</span></button>)}
    </div>
    <div className="list">
      {list.map(t => <Row key={t.id} t={t} p={p} />)}
      {!list.length && <div className="empty">{p.tab === 'open' ? (p.comments.length ? 'Nothing left to decide.' : <><MessageSquarePlus /><b>Select text to comment on it</b>Every comment is a thread of its own. You can send several and keep reading while the models answer.</>) : p.tab === 'later' ? 'Comments you put off appear here.' : 'Accepted and closed comments appear here.'}</div>}
    </div>
    {held > 0 && <div className="strip" role="status"><CloudOff /><span>No internet. {held} saved, sent when it is back.</span></div>}
    {drafts > 0 && <div className="strip"><span>{plural(drafts, 'comment')} not sent</span><span className="gap" /><button className="btn line small" onClick={p.act.sendDrafts}>Send {drafts > 1 ? 'all' : 'it'}</button></div>}
  </>
}

function look(t: Thread, fresh: boolean): { icon: ReactNode; cls: string; text: string } {
  const r = lastRound(t).replies, busy = r.filter(a => a.state === 'running'), edits = r.filter(a => a.edits.length), names = (l: Reply[]) => l.map(a => a.label).join(', ')
  if (t.status === 'draft') return { icon: <CircleDashed />, cls: '', text: 'Not sent' }
  if (isHeld(t)) return { icon: <CloudOff />, cls: '', text: 'Waiting for internet' }
  if (busy.length) return { icon: <LoaderCircle className="spin" />, cls: 'busy', text: `${names(busy)}: ${busy[0].activity.toLowerCase() || 'thinking'}` }
  if (t.status === 'accepted') return { icon: <CircleCheck />, cls: 'good', text: `Accepted${shownReply(t) ? ' from ' + shownReply(t)!.label : ''}` }
  if (t.status === 'rejected') return { icon: <CircleSlash />, cls: '', text: 'Closed without changes' }
  if (r.length && r.every(a => a.state === 'error')) return { icon: <CircleAlert />, cls: 'bad', text: 'No answer' }
  const cls = fresh ? 'new' : ''
  if (t.status === 'later') return { icon: <Clock />, cls, text: edits.length ? `Suggestion from ${names(edits)}` : 'For later' }
  return edits.length ? { icon: <PencilLine />, cls, text: `Suggestion from ${names(edits)}` } : { icon: <MessageSquare />, cls, text: r.length ? `Answer from ${names(r)}` : 'Not answered' }
}

function Row({ t, p }: { t: Thread; p: PanelProps }) {
  const fresh = p.fresh.has(t.id), l = look(t, fresh), round = lastRound(t)
  return (
    <button className={'row' + (fresh ? ' fresh' : '')} onClick={() => p.act.open(t.id)}>
      <span className={'state ' + l.cls}>{l.icon}</span>
      <span className="body">
        <span className="c">{round.by && <b>{round.by}: </b>}{round.ask}</span>
        <Tex className="q" tex={t.about} ctx={p.ctx} />
        <span className="m">{l.text}{t.file !== p.file && ` · ${t.file}`}</span>
      </span>
      {fresh && <span className="dot" aria-label="New answer" />}
    </button>
  )
}

// ---------- one conversation ----------
const Say = ({ x }: { x: Round }) => <div className="say">{x.by && <b>{x.by}</b>}{x.ask}</div>
const Diff = ({ e, ctx }: { e: Edit; ctx: Context }) => <div className="newtext" dangerouslySetInnerHTML={{ __html: diffHtml({ ...e, from: 0, to: 0 }, ctx) }} />

function Who({ replies, r, onPick, children }: { replies: Reply[]; r: Reply; onPick: (a: Reply) => void; children?: ReactNode }) {
  if (replies.length < 2) return <div className="who"><Glyph provider={provider(r)} />{r.label}<span className="gap" />{children}</div>
  return <div className="who models" role="group" aria-label="Answers">{replies.map(a => <button key={a.id} className="btn small" aria-pressed={a === r} onClick={() => onPick(a)}><Glyph provider={provider(a)} />{a.label}{a.state === 'running' && <LoaderCircle className="spin" />}</button>)}<span className="gap" />{children}</div>
}

function Said({ r, ctx }: { r: Reply; ctx: Context }) {
  if (r.state === 'running') return <p className="doing" role="status"><LoaderCircle className="spin" />{r.activity || 'Thinking'}</p>
  if (r.state === 'waiting') return <p className="doing" role="status"><CloudOff />Saved. {r.label} will be asked when there is internet.</p>
  return <>
    {r.state === 'error' ? <p className="bad">{r.text || 'No answer'}</p> : r.text && <Rich text={r.text} ctx={ctx} />}
    {r.read.length > 0 && <details className="src"><summary>Looked at {plural(r.read.length, 'source')} in {r.seconds} s</summary>{r.read.map(f => <div key={f}>{/^https?:/.test(f) ? <a href={f} target="_blank" rel="noreferrer">{f}</a> : f}</div>)}</details>}
  </>
}

/** An earlier question in a comment, with its answers. */
function Past({ x, ctx }: { x: Round; ctx: Context }) {
  const [id, setId] = useState(''), r = x.replies.find(a => a.id === id) ?? x.replies.find(a => a.state === 'done') ?? x.replies[0]
  return <div className="turn"><Say x={x} />{r && <div className="answer"><Who replies={x.replies} r={r} onPick={a => setId(a.id)} /><Said r={r} ctx={ctx} />{r.edits.length > 0 && <details className="src"><summary>Earlier suggestion</summary>{r.edits.map((e, i) => <Diff key={i} e={e} ctx={ctx} />)}</details>}</div>}</div>
}

function Opened(p: PanelProps & { t: Thread; news: number }) {
  const { t, act, ctx, editing } = p, round = lastRound(t), replies = round.replies, r = replies.find(a => a.id === t.selected) ?? replies[0]
  const [compare, setCompare] = useState(false), [draft, setDraft] = useState<string[]>([]), body = useRef<HTMLDivElement>(null)
  const list = p.comments.filter(x => TABS[p.tab].includes(x.status)), at = list.indexOf(t)
  const undecided = t.status === 'open' || t.status === 'later', here = p.file === t.file
  const usable = !!r && r.state === 'done' && r.edits.length > 0 && (!here || fits(p.source, r, t)), options = replies.filter(a => a.state === 'done' && a.edits.length > 0 && (!here || fits(p.source, a, t)))
  const held = isHeld(t), busy = isBusy(t), names = p.picks.map(k => p.models.find(m => m.id === k.model)?.label).filter(Boolean).join(', ')
  useEffect(() => { if (editing && r) setDraft(r.edits.map(e => e.new)) }, [editing, r?.id])
  // A long conversation opens at its latest question.
  useLayoutEffect(() => { const b = body.current; if (b && t.rounds.length > 1) b.scrollTop = b.querySelector<HTMLElement>('.latest')!.offsetTop - 8 }, [t.rounds.length])
  const accept = () => act.accept(t, editing ? r!.edits.map((e, i) => ({ old: e.old, new: draft[i] ?? e.new })) : r!.edits)

  return <>
    <div className="subbar">
      <button className="btn small" onClick={act.back} title="Back to all comments (Esc)"><ArrowLeft />All comments{p.news > 0 && <span className="badge">{p.news} new</span>}</button>
      <span className="gap" />
      {at >= 0 && list.length > 1 && <><span className="dim num2">{at + 1} of {list.length}</span>
        <button className="btn icon" aria-label="Previous comment" title="Previous comment (K)" disabled={at < 1} onClick={() => act.move(-1)}><ArrowUp /></button>
        <button className="btn icon" aria-label="Next comment" title="Next comment (J)" disabled={at === list.length - 1} onClick={() => act.move(1)}><ArrowDown /></button></>}
    </div>
    <div className="talk" ref={body} id="opened" tabIndex={-1}>
      <button className="quote" onClick={() => act.show(t)} title="Show it in the text"><Tex tex={t.about} ctx={ctx} /></button>
      {t.rounds.slice(0, -1).map(x => <Past key={x.id} x={x} ctx={ctx} />)}
      <div className="turn latest">
        <Say x={round} />
        {r && <div className="answer">
          <Who replies={replies} r={r} onPick={a => { p.setEditing(false); setCompare(false); act.select(t, a.id) }}>
            {undecided && options.length > 1 && <button className="btn small" aria-pressed={compare} onClick={() => { p.setEditing(false); setCompare(!compare) }}>Compare</button>}
            {undecided && !busy && names && <button className="btn icon" onClick={() => act.again(t)} aria-label={`Ask ${names} too`} title={`Ask ${names} too`}><RotateCw /></button>}
          </Who>
          {compare && undecided ? options.map(a => <div className="sugg" key={a.id}>
            <div className="who"><Glyph provider={provider(a)} />{a.label}</div>{a.edits.map((e, i) => <Diff key={i} e={e} ctx={ctx} />)}
            <div className="acts"><button className="btn main small" onClick={() => { act.select(t, a.id); act.accept(t, a.edits) }}><Check />Accept this one</button></div>
          </div>) : <>
            <Said r={r} ctx={ctx} />
            {r.state === 'done' && r.edits.length > 0 && <div className="sugg">
              {editing ? r.edits.map((e, i) => <textarea key={i} className="edit" aria-label="Edit the suggestion" autoFocus={i === 0} value={draft[i] ?? e.new} onChange={x => setDraft(d => { const n = [...(d.length ? d : r.edits.map(y => y.new))]; n[i] = x.target.value; return n })} onKeyDown={x => { if (x.key === 'Enter' && (x.metaKey || x.ctrlKey)) { x.preventDefault(); accept() } if (x.key === 'Escape') { x.stopPropagation(); p.setEditing(false) } }} />)
                : (t.status === 'accepted' && t.applied.length ? t.applied : r.edits).map((e, i) => <Diff key={i} e={e} ctx={ctx} />)}
            </div>}
            {undecided && r.state === 'done' && r.edits.length > 0 && !usable && <p className="dim">The text has changed since this suggestion, so it no longer fits. Ask again for a new one.</p>}
          </>}
        </div>}
        {!replies.length && t.status === 'open' && names && <button className="btn line" onClick={() => act.again(t)}>Ask {names}</button>}
        {round.by && !replies.length && t.from === t.to && <p className="dim">This passage has changed since {round.by} read it.</p>}
      </div>
    </div>
    <div className="foot2">
      <div className="acts">
        {undecided && usable && !compare && <button className="btn main" onClick={accept}><Check />Accept <kbd>{editing ? `${CTRL} ↵` : 'A'}</kbd></button>}
        {undecided && usable && !compare && <button className="btn line" onClick={() => p.setEditing(!editing)}>{editing ? 'Cancel edit' : <>Edit <kbd>E</kbd></>}</button>}
        {undecided && !busy && !editing && <button className="btn line" onClick={() => act.status(t, 'rejected')}>{options.length ? 'Reject' : 'Resolve'} <kbd>R</kbd></button>}
        {t.status === 'open' && !busy && !editing && <button className="btn" onClick={() => act.status(t, 'later')}>Later <kbd>L</kbd></button>}
        {t.status === 'later' && !editing && <button className="btn" onClick={() => act.status(t, 'open')}>Move to open</button>}
        {held && <button className="btn line" onClick={() => act.stop(t)}><Square className="solid" />Do not send</button>}
        {(t.status === 'accepted' || t.status === 'rejected') && <button className="btn line" onClick={() => act.reopen(t)}>{t.status === 'accepted' ? 'Undo and reopen' : 'Reopen'}</button>}
        {t.status === 'draft' && <><button className="btn main" disabled={!names} onClick={() => act.again(t)}>Send</button><ModelPicker models={p.models} picks={p.picks} setPicks={p.setPicks} /></>}
        {(t.status === 'draft' || t.status === 'rejected') && <button className="btn" onClick={() => act.remove(t)}><Trash2 />Delete</button>}
      </div>
      {t.status !== 'draft' && <Composer text={p.drafts[t.id] ?? ''} setText={s => p.write(t.id, s)} label="Reply" placeholder="Reply in this thread" models={p.models} picks={p.picks} setPicks={p.setPicks} busy={busy && !held} stop={() => act.stop(t)} send={() => act.reply(t, p.drafts[t.id] ?? '')} />}
    </div>
  </>
}

// ---------- chats about the whole paper ----------
const STARTERS = ['What would a critical reviewer attack first?', 'Does every claim in the abstract have support in the results?', 'Which passages could be cut or shortened?']

function Chat(p: PanelProps) {
  const t = p.chats.find(x => x.id === p.chat), key = t?.id ?? 'chat', [sure, setSure] = useState(false), body = useRef<HTMLDivElement>(null)
  const last = t && lastRound(t).replies.map(a => a.state + a.text.length).join()
  useLayoutEffect(() => { const b = body.current; if (b) b.scrollTop = b.scrollHeight }, [t?.id, t?.rounds.length])
  // An answer scrolls into view only if the reader was already at the end, and never past its first line.
  useLayoutEffect(() => {
    const b = body.current, turn = b?.querySelector<HTMLElement>('.turn:last-child')
    if (b && turn && b.scrollHeight - b.scrollTop - b.clientHeight < 1200) b.scrollTop = Math.min(b.scrollHeight, turn.offsetTop - 8)
  }, [last])
  useEffect(() => setSure(false), [t?.id])
  const title = (x: Thread) => x.rounds[0].ask
  return <>
    <div className="subbar">
      {p.chats.length > 0 ? <Menu className="small title" width={320} label="Your chats" button={<><span>{t ? title(t) : 'New chat'}</span><ChevronDown /></>}>
        {close => <div className="scroll">{p.chats.map(x => <button key={x.id} aria-pressed={x === t} onClick={() => { p.act.chat(x.id); close() }}><span className="one">{title(x)}</span>{isBusy(x) ? <LoaderCircle className="spin" /> : p.fresh.has(x.id) ? <span className="dot" /> : null}</button>)}</div>}
      </Menu> : <span className="dim pad">About the whole paper</span>}
      <span className="gap" />
      {t && (sure ? <><button className="btn small bad" onClick={() => p.act.remove(t)}>Delete chat</button><button className="btn icon" aria-label="Keep it" onClick={() => setSure(false)}><X /></button></> : <button className="btn icon" aria-label="Delete this chat" title="Delete this chat" onClick={() => setSure(true)}><Trash2 /></button>)}
      {t && <button className="btn small line" onClick={() => p.act.chat('')}><Plus />New chat</button>}
    </div>
    <div className="talk" ref={body}>
      {t ? t.rounds.map(x => <ChatTurn key={x.id} t={t} x={x} p={p} />) : <div className="empty start"><b>Ask about the whole paper</b>The model reads all of it. Changes it suggests can be accepted here or opened as comments.
        <div className="starters">{STARTERS.map(s => <button key={s} className="btn line" onClick={() => { p.write('chat', s); document.querySelector<HTMLElement>('.panel textarea')?.focus() }}>{s}</button>)}</div></div>}
    </div>
    <div className="foot2"><Composer key={key} focus text={p.drafts[key] ?? ''} setText={s => p.write(key, s)} label="Message" placeholder={t ? 'Reply' : 'Ask about the paper'} models={p.models} picks={p.picks} setPicks={p.setPicks} busy={!!t && lastRound(t).replies.some(a => a.state === 'running')} stop={() => t && p.act.stop(t)} send={() => p.act.reply(t, p.drafts[key] ?? '')} /></div>
  </>
}

function ChatTurn({ t, x, p }: { t: Thread; x: Round; p: PanelProps }) {
  const [id, setId] = useState(''), [taking, setTaking] = useState(false), r = x.replies.find(a => a.id === id) ?? x.replies.find(a => a.state === 'done') ?? x.replies[0]
  const made = (i: number) => p.comments.find(c => c.id === r?.made?.[i]), left = r?.edits.filter((_, i) => !made(i)).length ?? 0
  const take = async (i: number | undefined, accept: boolean) => { setTaking(true); await p.act.take(t, r!.id, i, accept); setTaking(false) }
  return (
    <div className="turn">
      <Say x={x} />
      {!x.replies.length && x === lastRound(t) && <button className="btn line" onClick={() => p.act.again(t)}>Send</button>}
      {r && <div className="answer">
        <Who replies={x.replies} r={r} onPick={a => setId(a.id)} /><Said r={r} ctx={p.ctx} />
        {r.state === 'done' && r.edits.map((e, i) => { const c = made(i); return <div className="sugg" key={i}>
          <Diff e={e} ctx={p.ctx} />
          <div className="acts">{c ? <button className="btn small" onClick={() => p.act.open(c.id)}>{c.status === 'accepted' ? <><CircleCheck className="good" />Accepted</> : c.status === 'rejected' ? <><CircleSlash />Rejected</> : <><MessageSquare />Open as a comment</>}</button>
            : <><button className="btn main small" disabled={taking} onClick={() => void take(i, true)}><Check />Accept</button><button className="btn line small" disabled={taking} onClick={() => void take(i, false)}>Show in text</button></>}</div>
        </div> })}
        {r.state === 'done' && left > 1 && <button className="btn line small" disabled={taking} onClick={() => void take(undefined, false)}>Open all {left} as comments</button>}
      </div>}
    </div>
  )
}
