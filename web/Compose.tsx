import { X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Context, Model, Pick } from '../shared/types.ts'
import { Composer } from './Composer.tsx'
import { Tex } from './Rich.tsx'

const WIDTH = 400
type Box = { left: number; top: number; bottom: number }
/** A new comment, written next to the passage it is about. It follows the passage when the text scrolls. */
export function Compose({ place, quote, ctx, onClose, ...rest }: {
  place: () => Box | null; quote: string; ctx: Context; onClose: (discard: boolean) => void
  text: string; setText: (s: string) => void; placeholder?: string; models?: Model[]; picks?: Pick[]; setPicks?: (p: Pick[]) => void; send: () => Promise<boolean>; keep?: () => Promise<boolean>
}) {
  const root = useRef<HTMLDivElement>(null), last = useRef<Box | null>(null), [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const fit = () => {
    const b = last.current = place() ?? last.current, el = root.current; if (!el) return
    const h = el.offsetHeight, frame = document.querySelector('.doc')!.getBoundingClientRect(), mid = frame.left + frame.width / 2
    const left = Math.max(12, Math.min(b ? b.left - 60 : mid - WIDTH / 2, innerWidth - WIDTH - 12)), below = b ? b.bottom + 8 : frame.top + 80, above = b ? b.top - h - 8 : below
    const top = below + h > innerHeight - 12 && above > frame.top ? above : below
    setAt({ left, top: Math.max(frame.top + 8, Math.min(top, innerHeight - h - 12)) })
  }
  const run = useRef(fit); run.current = fit
  useLayoutEffect(() => {
    fit(); const again = () => run.current(), o = new ResizeObserver(again); o.observe(root.current!)
    addEventListener('scroll', again, true); addEventListener('resize', again)
    return () => { o.disconnect(); removeEventListener('scroll', again, true); removeEventListener('resize', again) }
  }, [])
  useLayoutEffect(() => { last.current = null; fit(); root.current?.querySelector('textarea')?.focus() }, [quote])
  useEffect(() => { const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(false) } }; const el = root.current!; el.addEventListener('keydown', esc); return () => el.removeEventListener('keydown', esc) })
  return (
    <div className="compose" role="dialog" aria-label="New comment" ref={root} style={{ width: WIDTH, left: at?.left ?? 0, top: at?.top ?? 0, opacity: at ? 1 : 0 }}>
      <div className="about"><Tex className="q" tex={quote} ctx={ctx} /><button className="btn icon" aria-label="Discard" title="Discard" onClick={() => onClose(true)}><X /></button></div>
      <Composer placeholder="Ask a question or say what to change" {...rest} label="New comment" />
    </div>
  )
}
