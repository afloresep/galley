import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { run } from './project.ts'

/**
 * Rebuilds a paper from its PDF without a model. A PDF only says where each piece of text is printed, so headings,
 * paragraphs and captions are found from sizes, fonts and gaps. Figures, tables and displayed equations are cut out
 * of the page as images: they look right, and nothing in them can come out wrong.
 */

type Item = { s: string; x: number; y: number; w: number; size: number; bold: boolean; italic: boolean; math: boolean }
type Line = { page: number; items: Item[]; x0: number; x1: number; y: number; size: number; text: string; bold: boolean; math: number; col: number }
export type Block = { page: number; kind: 'text' | 'head' | 'figure' | 'equation' | 'ref'; tex: string; image?: Cut }
type Cut = { page: number; x: number; y: number; w: number; h: number; name: string }
export type Rebuilt = { title: string; authors: string; blocks: Block[]; pages: number; raw: string[]; cuts: Cut[] }

const GREEK = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi o pi rho varsigma sigma tau upsilon varphi chi psi omega'.split(' ')
const SIGN: Record<string, string> = {
  '≤': '\\leq', '≥': '\\geq', '≠': '\\neq', '≈': '\\approx', '∼': '\\sim', '≃': '\\simeq', '≡': '\\equiv', '∈': '\\in', '∉': '\\notin', '⊂': '\\subset', '⊆': '\\subseteq', '∪': '\\cup', '∩': '\\cap', '∅': '\\emptyset',
  '→': '\\rightarrow', '←': '\\leftarrow', '↔': '\\leftrightarrow', '⇒': '\\Rightarrow', '↑': '\\uparrow', '↓': '\\downarrow', '∞': '\\infty', '∑': '\\sum', '∏': '\\prod', '∫': '\\int', '√': '\\surd', '∂': '\\partial', '∇': '\\nabla',
  '−': '-', '∗': '*', '⋆': '\\star', '·': '\\cdot', '×': '\\times', '÷': '\\div', '±': '\\pm', '∓': '\\mp', '∀': '\\forall', '∃': '\\exists', '∧': '\\wedge', '∨': '\\vee', '¬': '\\neg', '∥': '\\|', '∝': '\\propto', '≪': '\\ll', '≫': '\\gg',
  '⟨': '\\langle', '⟩': '\\rangle', '⊕': '\\oplus', '⊗': '\\otimes', '◦': '\\circ', '∘': '\\circ', '•': '\\bullet', '′': "'", '…': '\\ldots', '⋯': '\\cdots', 'ℓ': '\\ell', 'ℝ': '\\mathbb{R}', '✓': '\\checkmark', '✗': '\\times', '✔': '\\checkmark', '△': '\\triangle', '□': '\\square', '■': '\\blacksquare', '▲': '\\blacktriangle', '†': '\\dagger', '‡': '\\ddagger',
}
for (const [i, n] of GREEK.entries()) SIGN[String.fromCharCode(0x3b1 + i)] = n === 'o' ? 'o' : '\\' + n
for (const [c, n] of [['Γ', 'Gamma'], ['Δ', 'Delta'], ['∆', 'Delta'], ['Θ', 'Theta'], ['Λ', 'Lambda'], ['Ξ', 'Xi'], ['Π', 'Pi'], ['Σ', 'Sigma'], ['Φ', 'Phi'], ['Ψ', 'Psi'], ['Ω', 'Omega'], ['Ω', 'Omega'], ['ϕ', 'phi'], ['ϵ', 'epsilon'], ['µ', 'mu']]) SIGN[c] = '\\' + n

/** Characters pdfLaTeX does not know, told to it in the preamble so the text itself stays readable. */
export function declare(tex: string): string {
  const odd = [...new Set(tex)].filter(c => c > '\u017f' && !'–—‘’“”„‚‹›€™\u200b\ufeff'.includes(c)).sort()
  return odd.map(c => `\\DeclareUnicodeCharacter{${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}}{${SIGN[c] ? `\\ensuremath{${SIGN[c]}}` : /\s/.test(c) ? '~' : '?'}} % ${/\s/.test(c) ? 'space' : c}`).join('\n')
}

const MARK: Record<string, string> = { '´': '\u0301', '`': '\u0300', '¨': '\u0308', 'ˆ': '\u0302', '˜': '\u0303', 'ˇ': '\u030c', '¸': '\u0327', '˚': '\u030a' }
/** TeX can print an accent and its letter apart. */
const accents = (s: string) => s.replace(/([´`¨ˆ˜ˇ˚])\s?([\p{L}ı])/gu, (_, m, c) => ((c === 'ı' ? 'i' : c) + MARK[m]).normalize('NFC')).replace(/(\p{L})¸/gu, (_, c) => (c + MARK['¸']).normalize('NFC'))
const clean = (s: string) => s.replace(/[\ufb00-\ufb06\u{1d400}-\u{1d7ff}]/gu, c => c.normalize('NFKC')).replace(/\u00ad/g, '-').replace(/[\0-\x08\x0b-\x1f\ue000-\uf8ff\ufffd]/g, '')
const escape = (s: string) => s.replace(/[\\{}$%&#_^~]/g, c => ({ '\\': '\\textbackslash{}', '^': '\\textasciicircum{}', '~': '\\textasciitilde{}' })[c] ?? '\\' + c)
const inMath = (s: string) => [...s].map(c => (SIGN[c] ? SIGN[c] + (/[a-z]$/i.test(SIGN[c]) ? ' ' : '') : /[{}$%&#_]/.test(c) ? '\\' + c : /[\\^~]/.test(c) ? '' : c)).join('')

/** TeX does not allow two superscripts, or two subscripts, on one symbol. A prime counts as one. */
const single = (s: string) => s.replace(/(?:\s*(?:[\^_]\{(?:[^{}]|\{[^{}]*\})*\}|'))+/g, run => {
  let up = '', down = ''
  for (const m of run.matchAll(/([\^_])\{((?:[^{}]|\{[^{}]*\})*)\}|'/g)) if (m[1] === '_') down += m[2]; else up += m[2] ?? '\\prime '
  return (down && `_{${down}}`) + (up && `^{${up.trim()}}`)
})

/** One line's words with bold, italics, sub- and superscripts and inline symbols. */
function inline(l: Line, head = false): string {
  const parts: { kind: 'text' | 'b' | 'i' | 'm'; s: string }[] = []
  const add = (kind: 'text' | 'b' | 'i' | 'm', s: string) => { const last = parts.at(-1); if (last && (last.kind === kind || (!s.trim() && kind !== 'm'))) last.s += s; else parts.push({ kind, s }) }
  let end = NaN
  for (const it of l.items) {
    if (end === end && it.x - end > 0.17 * l.size && !/\s$/.test(parts.at(-1)?.s ?? ' ') && !/^\s/.test(it.s)) add(parts.at(-1)!.kind === 'm' ? 'text' : parts.at(-1)!.kind, ' ')
    end = it.x + it.w
    const small = it.size < 0.86 * l.size, up = l.y - it.y
    if (small && it.s.trim() && Math.abs(up) > 0.08 * l.size) add('m', `${up > 0 ? '^' : '_'}{${inMath(it.s.trim())}}`)
    else if (it.math && /[^\s.,;:]/.test(it.s)) add('m', inMath(it.s))
    else add(it.bold && !head ? 'b' : it.italic ? 'i' : 'text', escape(it.s))
  }
  return accents(parts.map(p => {
    const s = p.s.trim(), a = /^\s/.test(p.s) ? ' ' : '', b = /\s$/.test(p.s) ? ' ' : ''
    if (!s) return p.s
    return p.kind === 'm' ? `${a}$${single(s)}$${b}` : p.kind === 'b' ? `${a}\\textbf{${s}}${b}` : p.kind === 'i' ? `${a}\\emph{${s}}${b}` : p.s
  }).join('').replace(/ {2,}/g, ' ').replace(/\\(emph|textbf)\{([^{}]*)\} \\\1\{/g, '\\$1{$2 ')).trim()
}

const mode = (values: [number, number][]) => { const n = new Map<number, number>(); for (const [v, w] of values) n.set(v, (n.get(v) ?? 0) + w); return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0 }
const half = (n: number) => Math.round(n * 2) / 2

export async function readPdf(path: string): Promise<Rebuilt> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(readFileSync(path)), verbosity: 0, useSystemFonts: false, fontExtraProperties: true }).promise
  const pages: { w: number; h: number; lines: Line[]; top: number; foot: number }[] = [], raw: string[] = []
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), view = page.getViewport({ scale: 1 }), pw = view.width, ph = view.height
    await page.getOperatorList() // loads the real font names
    const { items } = await page.getTextContent(), fonts = new Map<string, string>()
    const name = (f: string) => { if (!fonts.has(f)) { let v = ''; try { v = page.commonObjs.get(f)?.name ?? '' } catch { /* not embedded */ } fonts.set(f, v) } return fonts.get(f)! }
    let all: Item[] = []
    for (const i of items) {
      if (!('str' in i) || !i.str) continue
      const [a, b, , d, x, y] = pdfjs.Util.transform(view.transform, i.transform)
      if (Math.abs(b) > 0.2 * Math.abs(a) || a < 0) continue // turned text, such as the arXiv stamp
      const f = name(i.fontName)
      all.push({ s: clean(i.str), x, y, w: i.width, size: Math.abs(d) || i.height, bold: /bold|black|heavy|semibold|medi(?!um)|cmbx|sfbx/i.test(f), italic: /ital|obl|cmti|slant|cmsl/i.test(f), math: /cmmi|cmsy|cmex|msam|msbm|cmbsy|cmmib|math|mtsy|mtmi|rmtmi|symbol/i.test(f) })
    }
    raw.push(all.map(i => i.s).join(' ').replace(/\s+/g, ' '))
    // Line numbers in the margin of a submission.
    const column = new Map<number, Item[]>()
    for (const i of all) if (/^\d{1,4}$/.test(i.s.trim()) && (i.x < 0.13 * pw || i.x > 0.87 * pw)) { const k = Math.round((i.x + i.w) / 4); column.set(k, [...(column.get(k) ?? []), i]) }
    const numbers = new Set([...column.values()].filter(c => c.length >= 15).flat())
    all = all.filter(i => !numbers.has(i))

    const lines: Line[] = []
    let cur: Item[] = []
    const close = () => {
      while (cur.length && !cur.at(-1)!.s.trim()) cur.pop()
      if (cur.length) {
        const size = mode(cur.map(i => [half(i.size), i.s.trim().length])), base = mode(cur.filter(i => half(i.size) === size).map(i => [half(i.y), i.s.length])), letters = cur.reduce((n, i) => n + i.s.trim().length, 0)
        const l: Line = { page: n, items: cur, x0: cur[0].x, x1: Math.max(...cur.map(i => i.x + i.w)), y: base, size, text: '', bold: cur.filter(i => i.bold).reduce((n, i) => n + i.s.trim().length, 0) > 0.6 * letters, math: cur.filter(i => i.math || i.size < 0.86 * size).reduce((n, i) => n + i.s.trim().length, 0) / Math.max(1, letters), col: 0 }
        let end = NaN
        for (const i of cur) { if (end === end && i.x - end > 0.17 * size && !/\s$/.test(l.text) && !/^\s/.test(i.s)) l.text += ' '; l.text += i.s; end = i.x + i.w }
        l.text = l.text.replace(/\s+/g, ' ').trim(); if (l.text) lines.push(l)
      }
      cur = []
    }
    for (const i of all) {
      const last = cur.at(-1)
      if (!last && !i.s.trim()) continue
      if (last) {
        const size = Math.max(...cur.map(c => c.size)), base = cur.find(c => c.size === size)!.y, gap = i.x - (last.x + last.w)
        const level = Math.abs(i.y - base) < (i.size < 0.86 * size || last.size < 0.86 * i.size ? 0.62 : 0.3) * size
        if (!level || gap > 1.6 * size || gap < -0.8 * size) close()
      }
      if (cur.length || i.s.trim()) cur.push(i)
    }
    close(); pages.push({ w: pw, h: ph, lines, top: 0.055 * ph, foot: 0.945 * ph })
    page.cleanup()
  }

  // Running heads, feet and page numbers.
  const seen = new Map<string, number>(), key = (l: Line) => `${l.text.replace(/\d+/g, '#')}|${Math.round(l.y / 4)}`
  const edge = (l: Line, h: number) => l.y < 0.1 * h || l.y > 0.9 * h
  for (const p of pages) for (const k of new Set(p.lines.filter(l => edge(l, p.h)).map(key))) seen.set(k, (seen.get(k) ?? 0) + 1)
  for (const p of pages) p.lines = p.lines.filter(l => {
    if (!edge(l, p.h) || ((seen.get(key(l)) ?? 0) < Math.min(3, Math.max(2, pages.length)) && !/^(page )?\d{1,4}( of \d+)?$/i.test(l.text))) return true
    if (l.y < 0.5 * p.h) p.top = Math.max(p.top, l.y + 0.8 * l.size); else p.foot = Math.min(p.foot, l.y - l.size)
    return false
  })

  const every = pages.flatMap(p => p.lines), body = mode(every.map(l => [l.size, l.text.length]))
  if (every.reduce((n, l) => n + l.text.length, 0) < 40 * doc.numPages) throw new Error('This PDF has no text inside, only pictures of pages, so it cannot be turned into an editable draft.')
  // Edges of the text, and whether the page has two columns.
  const prose = every.filter(l => Math.abs(l.size - body) < 0.6 && l.text.length > 25)
  const W = pages[0].w, wide = (l: Line) => l.x1 - l.x0 > 0.55 * W, ends = (ls: Line[]): [number, number] => [mode(ls.map(l => [half(l.x0), 1])), mode(ls.map(l => [half(l.x1), 1]))]
  // Some pages of a two-column paper have one, such as the appendix, and wide tables sit on pages turned sideways.
  const usual = prose.filter(wide).length < 0.5 * prose.length, columns = pages.map((p, n) => { const own = prose.filter(l => l.page === n + 1); return Math.abs(p.w - W) > 5 ? 0 : (own.length > 5 ? own.filter(wide).length < 0.4 * own.length : usual) ? 2 : 1 })
  const on = (k: number, right?: boolean) => prose.filter(l => columns[l.page - 1] === k && (right === undefined || l.x0 > 0.45 * W === right))
  const second = on(2, true).length ? ends(on(2, true))[0] : 0, edges = second ? [ends(on(2, false)), ends(on(2, true))] : [ends(prose)], single = [on(1).length ? ends(on(1)) : [edges[0][0], edges.at(-1)![1]] as [number, number]]
  const layout = pages.map((p, n) => (columns[n] === 0 && p.lines.length ? [[Math.min(...p.lines.map(l => l.x0)), Math.max(...p.lines.map(l => l.x1))] as [number, number]] : columns[n] === 2 && second ? edges : single))
  const at = (l: Line) => layout[l.page - 1][l.col]
  for (const l of every) l.col = layout[l.page - 1].length > 1 && (l.x0 + l.x1) / 2 > (edges[0][1] + second) / 2 && l.x1 - l.x0 < 0.6 * W ? 1 : 0
  const leading = mode(prose.slice(1).map((l, i) => [half(l.y - prose[i].y), l.y > prose[i].y && l.y - prose[i].y < 2.6 * body ? 1 : 0])) || 1.2 * body

  const cuts: Cut[] = [], captions = new Map<Line, Cut | null>(), gone = new Set<Line>()
  const isBody = (l: Line) => Math.abs(l.size - body) < 0.6 && l.text.length > 24 && l.math < 0.4 && l.x1 - l.x0 > 0.55 * (at(l)[1] - at(l)[0])
  const CAPTION = /^(Figure|Fig\.|Table|Scheme|Algorithm|Extended Data (?:Fig\.|Figure|Table)|Supplementary (?:Fig\.|Figure|Table))\s*[A-Z]?\d+(\.\d+)?\s*[.:|]/
  const rest = new Map<Line, Line[]>() // lines that continue a caption
  for (const [n, p] of pages.entries()) {
    const heads = p.lines.filter(l => CAPTION.test(l.text))
    for (const c of heads) {
      const i = p.lines.indexOf(c), more: Line[] = []
      for (let k = i + 1, prev = c; k < p.lines.length; prev = p.lines[k++]) { const l = p.lines[k]; if (Math.abs(l.size - c.size) > 0.6 || l.y <= prev.y || l.y - prev.y > 1.45 * c.size || CAPTION.test(l.text) || Math.abs(l.x0 - c.x0) > 3 * c.size) break; more.push(l) }
      rest.set(c, more)
    }
    const caps = heads.map(c => ({ c, all: [c, ...rest.get(c)!] })), inCap = new Set(caps.flatMap(x => x.all))
    for (const { c, all } of caps) {
      const x0 = Math.min(...all.map(l => l.x0)), x1 = Math.max(...all.map(l => l.x1)), span = layout[n].length < 2 || x1 - x0 > 0.55 * W || (x0 < edges[0][1] - 10 && x1 > second + 10)
      const [a, b] = span ? [layout[n][0][0], layout[n].at(-1)![1]] : at(c)
      const near = (l: Line) => !all.includes(l) && l.x0 < b - 4 && l.x1 > a + 4 && !gone.has(l)
      const solid = (l: Line) => near(l) && (isBody(l) || inCap.has(l) || (l.bold && l.size > body && l.text.length > 3))
      const top = c.y - c.size, bottom = Math.max(...all.map(l => l.y)) + 0.35 * c.size
      const above = Math.max(p.top, ...p.lines.filter(l => solid(l) && l.y < top).map(l => l.y + 0.35 * l.size)), below = Math.min(p.foot, ...p.lines.filter(l => solid(l) && l.y - l.size > bottom - 2).map(l => l.y - l.size))
      const count = (from: number, to: number) => p.lines.filter(l => near(l) && l.y > from && l.y - l.size < to).length
      const table = /table|algorithm/i.test(c.text.slice(0, 26)), down = table ? count(bottom, below) > 1 || top - above < 24 : top - above < 30 && below - bottom > 40
      const [y0, y1] = down ? [bottom + 1, below - 2] : [above + 2, top - 1]
      if (y1 - y0 < 14) { captions.set(c, null); continue }
      for (const l of p.lines) if (near(l) && !inCap.has(l) && l.y > y0 && l.y - 0.7 * l.size < y1) gone.add(l)
      const cut = { page: n + 1, x: Math.max(0, a - 4), y: y0, w: Math.min(p.w, b + 4) - Math.max(0, a - 4), h: y1 - y0, name: c.text.split(/[.:|]\s/)[0].toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/-$/, '') }
      // A table above a figure, with nothing between them: divide the space at the first wide gap.
      const other = cuts.find(o => o.page === cut.page && o.y < cut.y + cut.h - 2 && o.y + o.h > cut.y + 2 && o.x < cut.x + cut.w - 6 && o.x + o.w > cut.x + 6)
      if (other) {
        const y = Math.min(cut.y, other.y), stop = Math.max(cut.y + cut.h, other.y + other.h)
        const rows = p.lines.filter(l => l.y > y && l.y - l.size < stop && !inCap.has(l) && l.x0 < b && l.x1 > a).map(l => [l.y - l.size, l.y]).sort((m, k) => m[0] - k[0])
        let end = rows[0]?.[1] ?? y, at = (y + stop) / 2, most = 0
        for (const [t, u] of rows) { if (t - end > most) { most = t - end; at = (t + end) / 2; if (most > 1.4 * body) break } end = Math.max(end, u) }
        const [up, low] = down ? [cut, other] : [other, cut]
        up.y = y; up.h = at - y; low.y = at; low.h = stop - at
      }
      cuts.push(cut); captions.set(c, cut)
    }
  }

  // Reading order is the order in the file, which is right for papers made with TeX or Word.
  const blocks: Block[] = [], p1 = pages[0].lines.filter(l => l.y < 0.6 * pages[0].h && !gone.has(l))
  const big = Math.max(...p1.map(l => l.size)), titled = big > body + 1.5 ? p1.filter(l => l.size > big - 0.6) : []
  const title = titled.map(l => inline(l, true)).join(' ')
  const words = new Set(every.flatMap(l => l.text.toLowerCase().match(/[\p{L}]+(?:-[\p{L}]+)*/gu) ?? []))
  const join2 = (a: string, b: string) => {
    if (!a) return b
    const m = /(\p{L}+)-$/u.exec(a), r = /^(\p{L}+)/u.exec(b)
    if (m && r && /^\p{Ll}/u.test(b)) return words.has((m[1] + '-' + r[1]).toLowerCase()) && !words.has((m[1] + r[1]).toLowerCase()) ? a + b : a.slice(0, -1) + b
    return /[-–—/]$/.test(a) ? a + b : a + ' ' + b
  }
  const HEAD = /^((?:\d+|[A-Z])(?:\.\d+)*)\.?\s+(?=[\p{Lu}\d])/u, NAMED = /^(abstract|introduction|related work|background|methods?|materials and methods|results|results and discussion|discussion|conclusions?|acknowledge?ments?|references|bibliography|appendix|impact statement|data availability|code availability|author contributions|competing interests)\.?$/i
  let notes: Line[] = [], para: Line[] = [], kind: 'text' | 'ref' = 'text', started = !titled.length, authors: string[] = [], abstract = false
  const small = (l: Line) => l.size < body - 0.6 && l.y > 0.55 * pages[l.page - 1].h
  const footnotes = () => { let t = ''; const all: string[] = []; for (const [i, l] of notes.entries()) { if (i && (l.y < notes[i - 1].y || l.y - notes[i - 1].y > 1.5 * l.size || /^(\d{1,2}|[*†‡])\s?\p{Lu}/u.test(l.text))) { all.push(t); t = '' } t = join2(t, inline(l)) } if (t) all.push(t); for (const x of all) if (x.replace(/[^\p{L}]/gu, '').length > 3) blocks.push({ page: notes[0].page, kind: 'text', tex: `{\\footnotesize ${x}\\par}` }); notes = [] }
  const merge = (ls: Line[]) => { let t = ''; for (const l of ls) t = join2(t, inline(l)); return t.replace(/(\p{Ll})-\} \\(emph|textbf)\{(?=\p{Ll})/gu, '$1').replace(/\} \\(emph|textbf)\{/g, (m, c, i) => (t.lastIndexOf('\\', i) === t.lastIndexOf(`\\${c}{`, i) ? ' ' : m)) }
  const flush = () => { if (para.length) { const t = merge(para); blocks.push({ page: para[0].page, kind, tex: t }) } para = []; if (!abstract) footnotes() }
  const endAbstract = () => { if (abstract) { flush(); blocks.push({ page: blocks.at(-1)?.page ?? 1, kind: 'text', tex: '\\end{abstract}' }); abstract = false; footnotes() } }
  const flat = pages.flatMap(p => p.lines)
  const inCaption = new Set([...rest.values()].flat())
  for (let i = 0; i < flat.length; i++) {
    const l = flat[i], [a, b] = at(l), prev = para.at(-1)
    if (gone.has(l) || inCaption.has(l) || titled.includes(l)) continue
    if (captions.has(l)) {
      const cut = captions.get(l)!, t = merge([l, ...rest.get(l)!])
      const word = /table/i.test(l.text.slice(0, 20)) ? 'table' : 'figure', cap = t.replace(/^(\\textbf\{)?[^.:|]*?\d+(\.\d+)?\s*[.:|]\s*(\})?\s*/, (_, open, _n, shut) => (open && !shut ? '\\textbf{' : ''))
      const img = cut ? `  \\includegraphics[width=\\linewidth]{figures/${cut.name}.png}\n` : ''
      // A paragraph broken by a float goes on after it.
      const fig: Block = { page: l.page, kind: 'figure', image: cut ?? undefined, tex: `\\begin{${word}}[t]\n  \\centering\n${word === 'table' ? `  \\caption{${cap}}\n${img}` : `${img}  \\caption{${cap}}\n`}\\end{${word}}` }
      blocks.push(fig); continue
    }
    if (small(l) && kind === 'text' && (!prev || prev.size > l.size + 0.5)) { notes.push(l); continue }
    // The rest of an equation that is set on several levels, and its number.
    const eq = para.length ? undefined : blocks.at(-1)
    if (eq?.kind === 'equation' && eq.image!.page === l.page && l.x0 > eq.image!.x && l.x1 < eq.image!.x + eq.image!.w + 4 && l.y - 0.6 * l.size < eq.image!.y + eq.image!.h && l.y > eq.image!.y) { eq.image!.h = Math.max(eq.image!.h, l.y + 0.55 * l.size - eq.image!.y); continue }
    const text = l.text, numbered = HEAD.exec(text), strong = l.bold || l.size > body + 0.7
    const caps = text.length > 5 && text === text.toUpperCase() && /[A-Z]{4}/.test(text)
    const heading = text.length < 110 && !/[,;]$/.test(text) && ((numbered && strong && !/^\d+$/.test(text)) || (strong && l.x1 - l.x0 < 0.95 * (b - a) && (l.size > body + 0.7 || NAMED.test(text)) && /^\p{Lu}/u.test(text)) || (NAMED.test(text) && (strong || caps)))
    if (!started) {
      if (NAMED.test(text.replace(/[—.:-]+$/, '')) || heading || (isBody(l) && flat[i + 1] && isBody(flat[i + 1]) && flat[i + 2] && isBody(flat[i + 2]))) started = true
      else { if (l.math < 0.9) authors.push(inline(l)); continue }
    }
    if (heading) {
      // A long heading runs over two lines.
      const before = blocks.at(-1)
      if (!para.length && before?.kind === 'head' && !numbered && i && flat[i - 1].size === l.size && flat[i - 1].bold === l.bold && l.y > flat[i - 1].y && l.y - flat[i - 1].y < 1.5 * l.size && !NAMED.test(text)) { before.tex = before.tex.replace(/\}$/, ' ' + inline(l, true) + '}'); continue }
      flush(); endAbstract(); kind = 'text'
      const name = inline(l, true)
      if (/^abstract$/i.test(text)) { abstract = true; blocks.push({ page: l.page, kind: 'text', tex: '\\begin{abstract}' }); continue }
      if (/^(references|bibliography)$/i.test(text)) { blocks.push({ page: l.page, kind: 'head', tex: '\\section*{References}' }); kind = 'ref'; continue }
      const depth = numbered ? Math.min(3, numbered[1].split('.').length) : l.size > body + 1.4 ? 1 : NAMED.test(text) ? 1 : 2
      if (numbered && /^A$/.test(numbered[1])) blocks.push({ page: l.page, kind: 'text', tex: '\\appendix' })
      blocks.push({ page: l.page, kind: 'head', tex: `\\${['section', 'subsection', 'subsubsection'][depth - 1]}${numbered ? '' : '*'}{${numbered ? name.replace(/^(\S+)\s+/, '') : name}}` }); continue
    }
    const indented = l.x0 > a + 0.8 * body, short = prev && prev.x1 < at(prev)[1] - 2.5 * body
    // Displayed equations: set apart, mostly symbols.
    const numberAt = /\(\d+(\.\d+)?[a-z]?\)$/.test(text)
    // Not when it only continues a line of text.
    const inLine = !!prev && prev.page === l.page && Math.abs(prev.y - l.y) < 0.7 * l.size && prev.x1 < l.x0 + 2 && prev.x0 < a + 1.5 * body
    if (kind === 'text' && !inLine && (l.math > 0.45 || (numberAt && l.math > 0.15)) && (indented || l.x0 < a - 2) && l.x1 - l.x0 < 0.97 * (b - a)) {
      const around = pages[l.page - 1].lines.filter(o => o !== l && isBody(o) && o.col === l.col && Math.abs(o.y - l.y) > 0.5 * l.size)
      const y0 = Math.max(l.y - 2.3 * l.size, ...around.filter(o => o.y < l.y).map(o => o.y + 0.3 * o.size)), y1 = Math.min(l.y + 1.6 * l.size, ...around.filter(o => o.y > l.y).map(o => o.y - 0.85 * o.size)), last = blocks.at(-1)
      const cut = !para.length && last?.kind === 'equation' && last.image!.page === l.page && Math.abs(last.image!.x - (a - 4)) < 2 && y0 < last.image!.y + last.image!.h + 1.2 * body ? last.image! : null
      if (cut) { const end = Math.max(cut.y + cut.h, y1); cut.y = Math.min(cut.y, y0); cut.h = end - cut.y; continue }
      // The left side can be a line of its own.
      const lead = para.length === 1 && prev!.page === l.page && prev!.x1 - prev!.x0 < 0.5 * (b - a) && prev!.math > 0.1 && Math.abs(l.y - prev!.y) < 2.2 * body && !/[.:]$/.test(prev!.text) ? prev! : null
      if (lead) para = []
      flush()
      const from = lead ? Math.min(y0, lead.y - 1.25 * lead.size) : y0
      const c: Cut = { page: l.page, x: a - 4, y: from, w: b - a + 8, h: Math.max(y1, lead ? lead.y + 0.55 * lead.size : 0) - from, name: `equation-${cuts.filter(x => x.name.startsWith('equation')).length + 1}` }
      cuts.push(c); blocks.push({ page: l.page, kind: 'equation', image: c, tex: `\\includegraphics[width=\\linewidth]{figures/${c.name}.png}` }); continue
    }
    // Footnotes and stray bits smaller than the text stay as their own paragraphs.
    if (prev) {
      const jump = l.y < prev.y || l.page !== prev.page || l.col !== prev.col, gap = l.y - prev.y
      const bullet = /^(•|▪|–\s|\(\w\)\s|\d+[.)]\s)/.test(text) && short
      const hang = kind === 'ref' && (/^\[\d+\]|^\d+\.\s/.test(text) || (l.x0 < a + 2 && para.length > 0 && (prev.x0 > at(prev)[0] + 3 || (short && /[.)]$/.test(prev.text)))))
      const fresh = kind === 'ref' ? hang : (!jump && gap > 1.38 * leading) || Math.abs(l.size - prev.size) > 0.9 || bullet || (indented && prev.x0 < at(prev)[0] + 0.8 * body && (!!short || /[.:?!)]$/.test(prev.text))) || (!!short && /[.:?!]$/.test(prev.text)) || (l.items[0].bold && !prev.items.at(-1)!.bold && /[.:?!]$/.test(prev.text) && l.x0 < a + 2)
      if (fresh) flush()
    }
    para.push(l)
  }
  flush(); endAbstract(); footnotes()
  // Pieces of one equation can be far apart in the file.
  for (let i = 0; i < blocks.length; i++) {
    const c = blocks[i].image, o = blocks[i].kind === 'equation' && blocks.slice(Math.max(0, i - 6), i).find(b => b.kind === 'equation' && b.image!.page === c!.page && b.image!.x === c!.x && b.image!.y + b.image!.h > c!.y + 4 && b.image!.y < c!.y + c!.h - 4)
    if (o) { const end = Math.max(o.image!.y + o.image!.h, c!.y + c!.h); o.image!.y = Math.min(o.image!.y, c!.y); o.image!.h = end - o.image!.y; cuts.splice(cuts.indexOf(c!), 1); blocks.splice(i--, 1) }
  }
  // A float can end up between two halves of a sentence.
  for (let i = 0; i + 1 < blocks.length; i++) {
    let j = i + 1; while (blocks[j]?.kind === 'figure') j++
    const x = blocks[i], y = blocks[j]
    if (y && x.kind === 'text' && y.kind === 'text' && x.tex[0] !== '\\' && !/[.:?!)\]}”"]$/.test(x.tex) && /^\p{Ll}/u.test(y.tex)) { x.tex = join2(x.tex, y.tex); blocks.splice(j, 1); i-- }
  }
  return { title: title || 'Untitled', authors: authors.join(' \\\\ '), blocks, pages: doc.numPages, raw, cuts }
}

/** Cuts the figures out of the pages. Without pdftocairo there are no images, only captions. */
export async function cutOut(pdf: string, dir: string, cuts: Cut[]): Promise<boolean> {
  mkdirSync(join(dir, 'figures'), { recursive: true })
  const k = 220 / 72
  for (const c of cuts) await run('pdftocairo', ['-png', '-singlefile', '-r', '220', '-f', String(c.page), '-l', String(c.page), '-x', String(Math.round(c.x * k)), '-y', String(Math.round(c.y * k)), '-W', String(Math.round(c.w * k)), '-H', String(Math.round(c.h * k)), pdf, join(dir, 'figures', c.name)])
  return cuts.every(c => existsSync(join(dir, 'figures', c.name + '.png')))
}
