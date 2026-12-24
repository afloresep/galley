import { Fragment, type ReactNode } from 'react'
import { math, render } from '../shared/latex.ts'
import type { Context } from '../shared/types.ts'

/** The Markdown models answer with: paragraphs, lists, headings, code, bold, italics and formulas. */
export function Rich({ text, ctx }: { text: string; ctx: Context }) {
  const out: ReactNode[] = [], lines = text.replace(/\r/g, '').split('\n')
  for (let i = 0; i < lines.length;) {
    const l = lines[i]
    if (!l.trim()) { i++; continue }
    if (/^\s*```/.test(l)) { const from = ++i; while (i < lines.length && !/^\s*```/.test(lines[i])) i++; out.push(<pre key={i}>{lines.slice(from, i).join('\n')}</pre>); i++; continue }
    const head = /^#{1,6}\s+(.*)/.exec(l)
    if (head) { out.push(<h4 key={i}>{inline(head[1], ctx)}</h4>); i++; continue }
    const item = /^(\s*)([-*•]|\d+[.)])\s+/
    if (item.test(l)) {
      const ordered = /^\s*\d/.test(l), first = +(/\d+/.exec(l)?.[0] ?? 1), items: string[] = []
      for (; i < lines.length && (item.test(lines[i]) || (lines[i].trim() && /^\s+/.test(lines[i]))); ) {
        if (item.test(lines[i])) items.push(lines[i].replace(item, '')); else items[items.length - 1] += '\n' + lines[i].trim()
        i++
        // A blank line between two items does not end the list.
        if (!lines[i]?.trim() && item.test(lines[i + 1] ?? '') && /^\s*\d/.test(lines[i + 1]) === ordered) i++
      }
      const li = items.map((x, k) => <li key={k}>{inline(x, ctx)}</li>)
      out.push(ordered ? <ol key={i} start={first}>{li}</ol> : <ul key={i}>{li}</ul>); continue
    }
    const from = i; while (i < lines.length && lines[i].trim() && !item.test(lines[i]) && !/^\s*(```|#{1,6}\s)/.test(lines[i])) i++
    out.push(<p key={i}>{inline(lines.slice(from, Math.max(i, from + 1)).join('\n'), ctx)}</p>); i = Math.max(i, from + 1)
  }
  return <div className="rich">{out}</div>
}

function inline(s: string, ctx: Context): ReactNode[] {
  return s.split(/(`[^`\n]+`|\*\*[^*]+\*\*|(?<![\w*])\*[^*\s][^*\n]*\*(?![\w*])|\$[^$\n]+\$|\\\([\s\S]+?\\\)|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>"'`)\]]*[^\s<>"'`)\].,;:!?])/).map((p, i) => {
    if (i % 2 === 0) return <Fragment key={i}>{p}</Fragment>
    if (p[0] === '`') return <code key={i}>{p.slice(1, -1)}</code>
    if (p.startsWith('**')) return <b key={i}>{inline(p.slice(2, -2), ctx)}</b>
    if (p[0] === '*') return <i key={i}>{p.slice(1, -1)}</i>
    if (p[0] === '[' || /^http/.test(p)) {
      const to = p[0] === '[' ? /\(([^)]*)\)$/.exec(p)![1] : p, name = p[0] === '[' ? /^\[([^\]]*)\]/.exec(p)![1] : p.replace(/^https?:\/\/(www\.)?/, '')
      return /^https?:/.test(to) ? <a key={i} href={to} target="_blank" rel="noreferrer">{name}</a> : <span key={i} title={to}>{name}</span>
    }
    // "$5 and $10" is money, not a formula.
    if (p[0] === '$' && (/^\$\s|\s\$$/.test(p) || /^\$[\d.,]+\s+\w/.test(p))) return <Fragment key={i}>{p}</Fragment>
    return <span key={i} dangerouslySetInnerHTML={{ __html: math(p[0] === '$' ? p.slice(1, -1) : p.slice(2, -2), false, ctx) }} />
  })
}

export const Tex = ({ tex, ctx, className }: { tex: string; ctx: Context; className?: string }) => <span className={className} dangerouslySetInnerHTML={{ __html: render(tex, ctx) }} />
