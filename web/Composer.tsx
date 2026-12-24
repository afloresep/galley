import { ArrowUp, Check, ChevronDown, Square } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { Model, Pick } from '../shared/types.ts'
import { LOGO } from './logos.ts'

export const Glyph = ({ provider }: { provider: string }) => {
  const id = useId()
  return (
    <svg className={'glyph ' + provider} viewBox="0 0 24 24" aria-hidden="true">
      {provider === 'gemini' && <linearGradient id={id} x1="0" y1="1" x2="1" y2="0"><stop offset=".1" stopColor="#3f86f6" /><stop offset=".6" stopColor="#8f7be8" /><stop offset="1" stopColor="#e0708a" /></linearGradient>}
      <path d={LOGO[provider]} fill={provider === 'gemini' ? `url(#${id})` : undefined} />
    </svg>
  )
}

/** A menu beside its button. It is placed on the window, so no panel can cut it off. */
export function Menu({ label, className = '', button, children, width = 280, wide }: { label?: string; className?: string; button: ReactNode; children: (close: () => void) => ReactNode; width?: number; wide?: boolean }) {
  const [at, setAt] = useState<{ left: number; top?: number; bottom?: number; room: number } | null>(null), root = useRef<HTMLDivElement>(null)
  const close = () => setAt(null)
  const toggle = () => {
    if (at) return close()
    const b = root.current!.getBoundingClientRect(), up = b.top > innerHeight - b.bottom, left = Math.max(8, Math.min(b.left, innerWidth - width - 8))
    setAt(up ? { left, bottom: innerHeight - b.top + 6, room: b.top - 14 } : { left, top: b.bottom + 6, room: innerHeight - b.bottom - 14 })
  }
  useEffect(() => {
    if (!at) return
    const off = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) close() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); root.current?.querySelector('button')?.focus() } }
    addEventListener('mousedown', off); addEventListener('keydown', esc, true); addEventListener('resize', close)
    return () => { removeEventListener('mousedown', off); removeEventListener('keydown', esc, true); removeEventListener('resize', close) }
  }, [at])
  return (
    <div className={'menuroot' + (wide ? ' wide' : '')} ref={root}>
      <button type="button" className={'btn ' + className} aria-label={label} title={label} aria-haspopup="true" aria-expanded={!!at} onClick={toggle}>{button}</button>
      {at && <div className="menu" style={{ left: at.left, top: at.top, bottom: at.bottom, width, maxHeight: at.room }}>{children(close)}</div>}
    </div>
  )
}

const EFFORTS = ['low', 'medium', 'high']
export function ModelPicker({ models, picks, setPicks, max = 3 }: { models: Model[]; picks: Pick[]; setPicks: (p: Pick[]) => void; max?: number }) {
  const chosen = picks.map(k => models.find(m => m.id === k.model)).filter(m => !!m), effort = picks[0]?.effort ?? 'medium'
  const toggle = (id: string) => {
    if (max === 1) return setPicks([{ model: id, effort }])
    const on = picks.some(k => k.model === id)
    if (!on) setPicks([...picks.filter(k => models.some(m => m.id === k.model)), { model: id, effort }].slice(-max)); else if (picks.length > 1) setPicks(picks.filter(k => k.model !== id))
  }
  return (
    <Menu className="chip" width={300} button={<>{chosen.length ? <>{chosen.map(m => <Glyph key={m.id} provider={m.provider} />)}<span>{chosen.length > 1 ? `${chosen.length} models` : chosen[0].label}</span></> : 'Choose a model'}<ChevronDown /></>}>
      {close => <>
        <p>{max > 1 ? `Pick up to ${max} to compare their answers` : 'Which model reads the pages'}</p>
        <div className="scroll">{models.map(m => { const on = picks.some(k => k.model === m.id); return <button key={m.id} aria-pressed={on} onClick={() => { toggle(m.id); if (max === 1) close() }}><Glyph provider={m.provider} />{m.label}<small>{m.plan}</small><span className="tick">{on && <Check />}</span></button> })}</div>
        {!models.length && <p>No signed-in model found. Install and sign in to codex, claude or agy, then restart Galley.</p>}
        <div className="effort"><span>Thinking</span><div className="seg">{EFFORTS.map(e => <button key={e} aria-pressed={effort === e} onClick={() => setPicks(picks.map(k => ({ ...k, effort: e })))}>{e[0].toUpperCase() + e.slice(1)}</button>)}</div></div>
      </>}
    </Menu>
  )
}

type Props = {
  text: string; setText: (s: string) => void; label: string; placeholder: string; /** None in a review copy. */ models?: Model[]; picks?: Pick[]; setPicks?: (p: Pick[]) => void
  send: () => Promise<boolean>; keep?: () => Promise<boolean>; stop?: () => void; busy?: boolean; focus?: boolean; box?: RefObject<HTMLTextAreaElement | null>
}
/** The box for writing. Enter sends and Shift Enter starts a new line. */
export function Composer({ text, setText, label, placeholder, models, picks = [], setPicks, send, keep, stop, busy, focus, box }: Props) {
  const own = useRef<HTMLTextAreaElement>(null), area = box ?? own, [sending, setSending] = useState(false)
  const ready = !!text.trim() && !sending && !busy, chosen = !models || picks.some(k => models.some(m => m.id === k.model))
  useEffect(() => { if (focus) area.current?.focus() }, [])
  // Browsers without field-sizing.
  useLayoutEffect(() => { const a = area.current; if (a && !CSS.supports('field-sizing', 'content')) { a.style.height = 'auto'; a.style.height = a.scrollHeight + 2 + 'px' } }, [text])
  const go = async (f: () => Promise<boolean>) => { if (!ready) return; setSending(true); if (await f()) setText(''); setSending(false) }
  return (
    <div className="box">
      <textarea ref={area} rows={1} value={text} aria-label={label} placeholder={placeholder} onChange={e => setText(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (chosen) void go(send) } }} />
      <div className="bar">
        {models && setPicks && <ModelPicker {...{ models, picks, setPicks }} />}
        <span className="gap" />
        {keep && <button type="button" className="btn" disabled={!ready} onClick={() => void go(keep)} title="Keep it here and send it later, together with others">Save draft</button>}
        {busy && stop ? <button type="button" className="send" onClick={stop} aria-label="Stop" title="Stop"><Square className="solid" /></button>
          : <button type="button" className="send" disabled={!ready || !chosen} onClick={() => void go(send)} aria-label="Send" title="Send (Enter)"><ArrowUp /></button>}
      </div>
    </div>
  )
}
