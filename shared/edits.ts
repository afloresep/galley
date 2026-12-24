import type { Edit } from './types.ts'

export type Placed = Edit & { from: number; to: number }

/** Finds `old` in the source. Exact match first, then ignoring how whitespace is laid out. */
export function place(source: string, edit: Edit, near = 0): Placed | null {
  const old = edit.old.trim()
  if (!old) return null
  const hits: [number, number][] = []
  for (let i = source.indexOf(old); i >= 0; i = source.indexOf(old, i + 1)) hits.push([i, i + old.length])
  if (!hits.length) {
    const flexible = old.split(/\s+/).map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')
    for (const m of source.matchAll(new RegExp(flexible, 'g'))) hits.push([m.index, m.index + m[0].length])
  }
  if (!hits.length) return null
  const [from, to] = hits.reduce((a, b) => (Math.abs(b[0] - near) < Math.abs(a[0] - near) ? b : a))
  return { old: source.slice(from, to), new: edit.new.trim(), from, to }
}

/** All edits of a reply, or null when any is missing or two overlap: a suggestion applies whole or not at all. */
export function placeAll(source: string, edits: Edit[], near: number): Placed[] | null {
  const out: Placed[] = []
  for (const e of edits) {
    const p = place(source, e, near)
    if (!p) return null
    out.push(p)
  }
  out.sort((a, b) => a.from - b.from)
  return out.some((p, i) => i > 0 && p.from < out[i - 1].to) ? null : out
}

export type Part = { kind: 'same' | 'del' | 'ins'; text: string }

/** Splits on whitespace, but keeps \cmd{two words}, $a + b$ and citations in one piece. */
function words(s: string): string[] {
  const out: string[] = []
  let cur = '', depth = 0, math = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') { cur += c + (s[i + 1] ?? ''); i++; continue }
    if (c === '$') math = !math
    if (c === '{' || c === '[') depth++
    if (c === '}' || c === ']') depth = Math.max(0, depth - 1)
    if (/\s/.test(c) && !depth && !math) { if (cur) out.push(cur); cur = '' } else cur += c
  }
  if (cur) out.push(cur)
  return out
}

export function wordDiff(a: string, b: string): Part[] {
  const A = words(a), B = words(b)
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1))
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--)
      L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out: Part[] = []
  const push = (kind: Part['kind'], text: string) => {
    const last = out[out.length - 1]
    if (last?.kind === kind) last.text += ' ' + text
    else out.push({ kind, text })
  }
  // A patchwork of tiny changes is harder to read than old then new.
  if (L[0][0] < 0.45 * Math.max(A.length, B.length)) {
    if (A.length) push('del', A.join(' '))
    if (B.length) push('ins', B.join(' '))
    return out
  }
  let i = 0, j = 0, del: string[] = [], ins: string[] = []
  const flush = () => {
    if (del.length) push('del', del.join(' '))
    if (ins.length) push('ins', ins.join(' '))
    del = []; ins = []
  }
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { flush(); push('same', A[i]); i++; j++ }
    else if (j >= B.length || (i < A.length && L[i + 1][j] >= L[i][j + 1])) del.push(A[i++])
    else ins.push(B[j++])
  }
  flush()
  return out
}

/** The words an edit really changes, so comments on the rest of the passage stay on their words. Together they give exactly the new text. */
export function changesOf(p: Placed): { from: number; to: number; insert: string }[] {
  const A = p.old.match(/\s+|\S+/g) ?? [], B = p.new.match(/\s+|\S+/g) ?? []
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1))
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out: { from: number; to: number; insert: string }[] = []
  let i = 0, j = 0, at = p.from
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { at += A[i++].length; j++; continue }
    const c = { from: at, to: at, insert: '' }
    while ((i < A.length || j < B.length) && !(i < A.length && j < B.length && A[i] === B[j])) {
      if (j >= B.length || (i < A.length && L[i + 1][j] >= L[i][j + 1])) c.to = at += A[i++].length; else c.insert += B[j++]
    }
    out.push(c)
  }
  return out
}

/** Paragraphs that differ between two versions of a file, paired so each can be shown as a word diff. */
export function changedParagraphs(a: string, b: string): { old: string; new: string }[] {
  const split = (s: string) => s.split(/\n\s*\n/).map(p => p.trim()).filter(Boolean)
  const A = split(a), B = split(b)
  const L = Array.from({ length: A.length + 1 }, () => new Uint16Array(B.length + 1))
  for (let i = A.length - 1; i >= 0; i--) for (let j = B.length - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1])
  const out: { old: string; new: string }[] = []
  let i = 0, j = 0, del: string[] = [], ins: string[] = []
  const flush = () => { for (let k = 0; k < Math.max(del.length, ins.length); k++) out.push({ old: del[k] ?? '', new: ins[k] ?? '' }); del = []; ins = [] }
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { flush(); i++; j++ }
    else if (j >= B.length || (i < A.length && L[i + 1][j] >= L[i][j + 1])) del.push(A[i++])
    else ins.push(B[j++])
  }
  flush()
  return out
}
