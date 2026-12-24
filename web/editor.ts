import { defaultKeymap, deleteCharBackward, deleteCharForward, history, historyKeymap, isolateHistory } from '@codemirror/commands'
import { openSearchPanel, search, searchKeymap } from '@codemirror/search'
import { Annotation, Compartment, EditorSelection, EditorState, StateEffect, StateField, Transaction, Facet, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, drawSelection, keymap, type DecorationSet } from '@codemirror/view'
import { changesOf, placeAll, wordDiff, type Placed } from '../shared/edits.ts'
import { guard, render, scan, type Piece } from '../shared/latex.ts'
import type { Anchor, Context, Edit } from '../shared/types.ts'

export type Mark = Anchor & { on: boolean; quiet: boolean; /** Has an answer nobody read yet. */ fresh?: boolean }
export type Look = { ctx: Context; marks: Mark[]; edits: Edit[]; near: number }
export type Events = {
  select: (range: { from: number; to: number; box: DOMRect | null } | null) => void
  change: () => void
  pick: (id: string) => void
  openFile: (name: string) => void
}

const setLook = StateEffect.define<Look>()
/** Show the LaTeX behind a range, or hide it again. */
const setSource = StateEffect.define<{ from: number; to: number } | null>()
/** Text replaced from outside, such as a reload from disk. Not something to save again. */
export const external = Annotation.define<boolean>()

class Html extends WidgetType {
  html: string; cls: string; block: boolean; range: [number, number] | null
  constructor(html: string, cls = '', block = false, range: [number, number] | null = null) { super(); this.html = html; this.cls = cls; this.block = block; this.range = range }
  eq(o: Html) { return o.html === this.html && o.cls === this.cls && String(o.range) === String(this.range) }
  toDOM(view: EditorView) {
    const el = document.createElement(this.block ? 'div' : 'span')
    el.className = this.cls; el.innerHTML = this.html
    if (this.block && this.range) {
      const [from, to] = this.range, bar = document.createElement('div')
      bar.className = 'cardbar'
      const add = (text: string, go: () => void) => { const b = document.createElement('button'); b.textContent = text; b.onmousedown = e => { e.preventDefault(); e.stopPropagation(); go() }; bar.append(b) }
      const review = view.state.facet(reviewing)
      if (!view.state.readOnly || review) {
        if (!/fold/.test(this.cls)) add('Comment', () => { view.dispatch({ effects: comment.of({ from, to }) }) })
        if (!review) add('Edit LaTeX', () => { const at = view.posAtDOM(el); openSource(view, at, Math.min(at + 1, view.state.doc.length)) })
      }
      el.append(bar)
      for (const img of el.querySelectorAll('img')) img.onload = () => view.requestMeasure()
    }
    return el
  }
  ignoreEvent(e: Event) { return this.block && (e.target as HTMLElement).tagName === 'BUTTON' }
}
/** A review copy: the text is fixed, but every part of it can be commented on. */
const reviewing = Facet.define<boolean, boolean>({ combine: v => v.includes(true) })
export const comment = StateEffect.define<{ from: number; to: number }>()

type Scanned = { pieces: Piece[] }
const looks = StateField.define<Look>({
  create: () => ({ ctx: { macros: {}, cites: {}, refs: {} }, marks: [], edits: [], near: 0 }),
  update(v, tr) {
    if (tr.docChanged && v.marks.length) v = { ...v, marks: v.marks.map(m => ({ ...m, ...moved(m, tr.changes) })) }
    for (const e of tr.effects) if (e.is(setLook)) v = { ...v, ...e.value }
    return v
  },
})
function moved(m: Anchor, c: { mapPos(p: number, a?: number): number }) { const from = c.mapPos(m.from, -1), to = c.mapPos(m.to, 1); return { from, to: Math.max(from, to) } }

const scanned = StateField.define<Scanned>({
  create: s => scan(s.doc.toString(), s.field(looks).ctx),
  update: (v, tr) => (tr.docChanged || tr.startState.field(looks).ctx !== tr.state.field(looks).ctx ? scan(tr.state.doc.toString(), tr.state.field(looks).ctx) : v),
})

/** The range whose LaTeX is open for editing. Only an explicit request opens it; it closes when the caret leaves. */
const opened = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update(v, tr) {
    if (v && tr.docChanged) v = { from: tr.changes.mapPos(v.from, -1), to: tr.changes.mapPos(v.to, 1) }
    for (const e of tr.effects) if (e.is(setSource)) v = e.value
    const s = tr.newSelection.main
    return v && (s.from < v.from || s.to > v.to) ? null : v
  },
})
const touches = (p: Piece, from: number, to: number) => !!p.scope && p.scope[0] < to && p.scope[1] > from
function openSource(view: EditorView, from: number, to: number) {
  let a = from, b = to
  for (const p of view.state.field(scanned).pieces) if (touches(p, from, to)) { a = Math.min(a, p.scope![0]); b = Math.max(b, p.scope![1]) }
  view.dispatch({ selection: { anchor: a }, effects: setSource.of({ from: a, to: b }), scrollIntoView: true }); view.focus()
}
const closeSource = (view: EditorView) => {
  const o = view.state.field(opened); if (!o) return false
  view.dispatch({ selection: { anchor: o.to }, effects: setSource.of(null) }); return true
}

export function diffHtml(p: Placed, ctx: Context) {
  return wordDiff(p.old, p.new).map(x => (x.kind === 'same' ? render(x.text, ctx) : `<${x.kind}>${render(x.text, ctx)}</${x.kind}>`)).join(' ')
}

type Drawn = { deco: DecorationSet; atoms: DecorationSet }
function decorate(state: EditorState): Drawn {
  const { ctx, marks, edits, near } = state.field(looks), src = state.doc.toString()
  const raw = state.readOnly ? null : state.field(opened)
  const placed = edits.length ? placeAll(src, edits, near) ?? [] : []
  const out: Range<Decoration>[] = [], atoms: Range<Decoration>[] = []
  const inEdit = (a: number, b: number) => placed.some(p => a < p.to && b > p.from)
  for (const p of placed) out.push(Decoration.replace({ widget: new Html(diffHtml(p, ctx), 'suggested') }).range(p.from, p.to))
  let edge = -1
  for (const p of state.field(scanned).pieces) {
    if (p.kind === 'line') { out.push(Decoration.line({ class: 'l-' + p.cls }).range(state.doc.lineAt(p.from).from)); continue }
    if (inEdit(p.from, p.to)) continue
    if (p.kind === 'mark') { if (p.to > p.from) out.push(Decoration.mark({ class: p.cls }).range(p.from, p.to)); continue }
    if (p.from < edge || p.to === p.from) continue
    if (p.kind === 'join') { out.push(Decoration.replace({ widget: SPACE }).range(p.from, p.to)); edge = p.to; continue }
    if (raw && touches(p, raw.from, raw.to)) continue
    edge = p.to
    atoms.push(ATOM.range(p.from, p.to))
    if (p.kind === 'hide') out.push(Decoration.replace({}).range(p.from, p.to))
    else if (p.kind === 'html') out.push(Decoration.replace({ widget: new Html(p.html!, p.cls) }).range(p.from, p.to))
    else {
      const noted = marks.find(m => !m.quiet && m.from < p.to && m.to > p.from)
      out.push(Decoration.replace({ widget: new Html(p.html!, `block ${p.cls}${noted ? ' noted' + (noted.on ? ' on' : '') + (noted.fresh ? ' fresh' : '') : ''}`, true, p.focus ?? [p.from, p.to]), block: true }).range(p.from, p.to))
    }
  }
  for (const m of marks) if (m.to > m.from && !inEdit(m.from, m.to) && (!m.quiet || m.on)) out.push(Decoration.mark({ class: 'note' + (m.on ? ' on' : '') + (m.fresh ? ' fresh' : ''), attributes: { 'data-note': m.id } }).range(m.from, m.to))
  if (raw && raw.to > raw.from) out.push(Decoration.mark({ class: 'source' }).range(raw.from, raw.to))
  return { deco: Decoration.set(out, true), atoms: Decoration.set(atoms, true) }
}

class Space extends WidgetType { eq() { return true } toDOM() { const s = document.createElement('span'); s.textContent = ' '; return s } }
const SPACE = new Space()
const ATOM = Decoration.mark({})

const decorations = StateField.define<Drawn>({
  create: decorate,
  update: (v, tr) => (tr.docChanged || tr.effects.length || tr.reconfigured || tr.startState.field(opened) !== tr.state.field(opened) ? decorate(tr.state) : v),
  // Hidden markup moves, selects and deletes as one unit.
  provide: f => [EditorView.decorations.from(f, d => d.deco), EditorView.atomicRanges.of(v => v.state.field(f).atoms)],
})

/** A double click on a rendered name takes all of it. CodeMirror does this for drags but not for double clicks. */
const whole = EditorState.transactionFilter.of(tr => {
  const r = tr.newSelection.main
  if (tr.docChanged || r.empty || !tr.isUserEvent('select.pointer')) return tr
  let { from, to } = r
  tr.startState.field(decorations).atoms.between(from, to, (a, b) => { if (a < to && b > from) { from = Math.min(from, a); to = Math.max(to, b) } })
  return from === r.from && to === r.to ? tr : [tr, { selection: r.head < r.anchor ? { anchor: to, head: from } : { anchor: from, head: to } }]
})

const guarded = EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || !(tr.isUserEvent('input') || tr.isUserEvent('delete'))) return tr
  const all: { from: number; to: number; insert: string }[] = []
  tr.changes.iterChanges((from, to, _a, _b, text) => all.push({ from, to, insert: text.toString() }))
  const s = tr.startState, raw = s.field(opened), c = all[0]
  if (all.length !== 1 || (raw && c.from >= raw.from && c.to <= raw.to)) return tr
  const typed = tr.isUserEvent('input.type'), g = guard(s.doc.toString(), s.field(scanned).pieces, c.from, c.to, c.insert, typed)
  // Whoever types a command or a formula wants to see it until it is finished.
  const code = typed && /[\\$]/.test(c.insert)
  if (!code && g.changes.length === 1 && g.changes[0].from === c.from && g.changes[0].to === c.to && g.changes[0].insert === c.insert) return tr
  return { changes: g.changes, selection: { anchor: g.caret }, scrollIntoView: true, userEvent: tr.annotation(Transaction.userEvent), effects: code ? setSource.of({ from: g.caret - c.insert.length, to: g.caret }) : [] }
})

/** Backspace and Delete step over hidden markup and remove what the writer sees next to it. */
const erase = (dir: -1 | 1) => (view: EditorView) => {
  const { state } = view, raw = state.field(opened), start = state.selection.main.head
  if (!state.selection.main.empty) return false
  let at = start
  for (let next: Piece | undefined; (next = state.field(scanned).pieces.find(p => p.to > p.from && (p.kind === 'hide' || p.pair) && (dir < 0 ? p.to : p.from) === at && !(raw && touches(p, raw.from, raw.to))));) at = dir < 0 ? next.from : next.to
  // One key press never removes a whole figure, table or the preamble. Select it to delete it.
  const doc = state.doc, out = dir < 0 ? at - 1 : at + 1, gap = doc.sliceString(Math.max(0, Math.min(at, out)), Math.min(doc.length, Math.max(at, out))) === '\n'
  if (state.field(scanned).pieces.some(p => p.kind === 'block' && !(raw && touches(p, raw.from, raw.to)) && [at, gap ? out : at].includes(dir < 0 ? p.to : p.from))) return true
  if (at === start) return false
  view.dispatch({ selection: { anchor: at } })
  return (dir < 0 ? deleteCharBackward : deleteCharForward)(view)
}

/** Enter starts a new paragraph: a single line break in LaTeX would change nothing on the page. */
const enter = (view: EditorView) => {
  const { state } = view, { from, to } = state.selection.main, line = state.doc.lineAt(from)
  const joined = state.field(scanned).pieces.some(p => (p.kind === 'join' && (p.to === line.from || p.from === line.to)))
  if (!joined && !(line.text.trim() && !/^\s*[\\%]/.test(line.text))) return false
  view.dispatch({ changes: { from, to, insert: '\n\n' }, selection: { anchor: from + 2 }, userEvent: 'input' }); return true
}

export class Manuscript {
  view: EditorView
  private lock = new Compartment()

  constructor(parent: HTMLElement, text: string, look: Look, events: Events, mode: 'edit' | 'read' | 'review') {
    const readOnly = mode !== 'edit'
    const report = () => {
      const r = this.view.state.selection.main
      if (r.empty) return events.select(null)
      const a = this.view.coordsAtPos(r.from, 1), b = this.view.coordsAtPos(r.to, -1)
      events.select({ from: r.from, to: r.to, box: b ? new DOMRect(b.left, a?.top ?? b.top, 0, b.bottom - (a?.top ?? b.top)) : null })
    }
    const extensions: Extension[] = [
      looks.init(() => look), scanned, opened, decorations, guarded, whole, history(), search({ top: true }), drawSelection(), EditorView.lineWrapping,
      reviewing.of(mode === 'review'),
      this.lock.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      keymap.of([{ key: 'Escape', run: closeSource }, { key: 'Backspace', run: erase(-1) }, { key: 'Delete', run: erase(1) }, { key: 'Enter', run: enter }, { key: 'Shift-Enter', run: v => { v.dispatch(v.state.replaceSelection('\n')); return true } }, ...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      EditorView.contentAttributes.of({ 'aria-label': 'Manuscript', spellcheck: 'false' }),
      EditorView.updateListener.of(u => {
        if (u.docChanged && !u.transactions.some(t => t.annotation(external))) events.change()
        for (const t of u.transactions) for (const e of t.effects) if (e.is(comment)) events.select({ ...e.value, box: null })
        if (u.selectionSet || (u.docChanged && !u.state.selection.main.empty)) queueMicrotask(report)
      }),
      EditorView.domEventHandlers({
        click: e => {
          const el = e.target as HTMLElement, file = el.closest<HTMLElement>('[data-open]')?.dataset.open
          if (file) { events.openFile(file); return true }
          const id = el.closest<HTMLElement>('[data-note]')?.dataset.note
          if (id && this.view.state.selection.main.empty) events.pick(id)
          return false
        },
      }),
    ]
    this.view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions }) })
  }

  get text() { return this.view.state.doc.toString() }
  look(l: Look) { this.view.dispatch({ effects: setLook.of(l) }) }
  /** Where each comment sits now, after any typing. */
  anchors(): Anchor[] { const d = this.view.state.doc; return this.view.state.field(looks).marks.map(m => ({ id: m.id, from: m.from, to: m.to, quote: d.sliceString(m.from, m.to) })) }
  replace(text: string) {
    const old = this.text; if (old === text) return
    let a = 0; while (a < old.length && old[a] === text[a]) a++
    let b = 0; while (b < old.length - a && b < text.length - a && old[old.length - 1 - b] === text[text.length - 1 - b]) b++
    this.view.dispatch({ changes: { from: a, to: old.length - b, insert: text.slice(a, text.length - b) }, annotations: external.of(true) })
  }
  /** Applies a suggestion as one undoable step. Returns what was really replaced, or null if the text moved on. */
  apply(edits: Edit[], near: number): Edit[] | null {
    const p = placeAll(this.text, edits, near); if (!p) return null
    this.view.dispatch({
      changes: p.flatMap(e => {
        if (e.new) return changesOf(e)
        // Removing a sentence should not leave its spacing behind.
        return [{ from: e.from, to: e.to + (/[ \n]/.test(this.text[e.to] ?? '') && /[ \n]/.test(this.text[e.from - 1] ?? '') ? 1 : 0), insert: '' }]
      }), annotations: isolateHistory.of('full'),
    })
    return p.map(e => ({ old: e.old, new: e.new }))
  }
  show(pos: number, y: 'center' | 'start' = 'center') { this.view.dispatch({ effects: EditorView.scrollIntoView(Math.min(pos, this.view.state.doc.length), { y, yMargin: 90 }) }) }
  /** Where a range is on the screen, or null when it is out of sight. */
  box(from: number, to: number) { const a = this.view.coordsAtPos(from, 1), b = this.view.coordsAtPos(to, -1); return a || b ? { left: (b ?? a)!.left, top: (a ?? b)!.top, bottom: (b ?? a)!.bottom } : null }
  clearSelection() { this.view.dispatch({ selection: EditorSelection.cursor(this.view.state.selection.main.head) }) }
  lineAt(pos: number) { return this.view.state.doc.lineAt(Math.min(pos, this.view.state.doc.length)).number }
  posOfLine(n: number) { const d = this.view.state.doc; return d.line(Math.max(1, Math.min(n, d.lines))).from }
  /** Whether the page hides any LaTeX in this range. */
  hides(from: number, to: number) { return this.view.state.field(scanned).pieces.some(p => touches(p, from, to)) }
  source(from: number, to: number) { openSource(this.view, from, to) }
  find() { openSearchPanel(this.view) }
  destroy() { this.view.destroy() }
}
