import katex from 'katex'
import type { Context } from './types.ts'

/**
 * Reads LaTeX source into "pieces": which ranges to hide, replace or style so the source reads like the
 * printed page. The text itself is never changed. `scope` is the whole construct, shown raw when its source is opened.
 */
export type Piece = {
  from: number
  to: number
  kind: 'hide' | 'html' | 'mark' | 'line' | 'block' | 'join'
  html?: string
  cls?: string
  scope?: [number, number]
  /** For markup that only works together with its other half, such as `\textbf{` and `}`: the range of both. */
  pair?: [number, number]
  /** For blocks: the part a comment should point at, such as a caption. */
  focus?: [number, number]
}

export const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const STYLE: Record<string, string> = { textbf: 'b', emph: 'i', textit: 'i', texttt: 'tt', textsc: 'sc', underline: 'u', textsuperscript: 'sup', textsubscript: 'sub', textsf: '', textrm: '', text: '', mbox: '' }
const HEAD: Record<string, number> = { section: 1, subsection: 2, subsubsection: 3 }
const DROP: Record<string, number> = {
  centering: 0, noindent: 0, newpage: 0, clearpage: 0, onecolumn: 0, twocolumn: 0, appendix: 0, raggedright: 0, small: 0, footnotesize: 0, scriptsize: 0, tiny: 0,
  large: 0, Large: 0, LARGE: 0, huge: 0, Huge: 0, normalfont: 0, selectfont: 0, normalsize: 0, bfseries: 0, itshape: 0, ttfamily: 0, sffamily: 0, xspace: 0, maketitle: 0, medskip: 0, smallskip: 0, bigskip: 0, par: 0, hfill: 0,
  vspace: 1, hspace: 1, bibliographystyle: 1, setcounter: 2, setlength: 2, addtolength: 2, renewcommand: 2, printAffiliationsAndNotice: 1, FloatBarrier: 0, protect: 0, textwidth: 0, columnwidth: 0,
}
const SYMBOL: Record<string, string> = {
  '%': '%', '&': '&', _: '_', '#': '#', $: '$', '{': '{', '}': '}', ',': '\u2009', ' ': ' ', ';': ' ', '/': '', '@': '', '-': '',
  ldots: '…', dots: '…', textendash: '–', textemdash: '—', dagger: '†', ddagger: '‡', S: '§', textbar: '|', textasciitilde: '~', textbackslash: '\\', LaTeX: 'LaTeX', TeX: 'TeX', quad: '  ', qquad: '    ', checkmark: '✓', cmark: '✓', xmark: '✗', copyright: '©', pm: '±', times: '×', textdegree: '°', ss: 'ß', o: 'ø', ae: 'æ', aa: 'å', AA: 'Å', AE: 'Æ', O: 'Ø', L: 'Ł', l: 'ł', oe: 'œ', OE: 'Œ', i: 'ı',
}
const ACCENT: Record<string, string> = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', c: '\u0327', v: '\u030c', '=': '\u0304', '.': '\u0307', u: '\u0306', H: '\u030b', r: '\u030a' }
const MATH_ENV = /^(equation|align|gather|multline|eqnarray|displaymath|math|flalign)\*?$/
const FLOAT_ENV = /^(figure|table|algorithm|algfloat|landscape|sidewaystable|wrapfigure|tabular|tabularx|longtable|algorithmic|algorithmbox|lstlisting|verbatim|minted|tikzpicture|thebibliography)\*?$/

/** Index just past the group that opens at `i` ('{' or '['), or -1. */
export function group(s: string, i: number, end = s.length): number {
  const open = s[i], close = open === '{' ? '}' : ']'
  let d = 0
  for (let k = i; k < end; k++) {
    if (s[k] === '\\') { k++; continue }
    if (s[k] === '%' ) { const n = s.indexOf('\n', k); if (n < 0) return -1; k = n; continue }
    if (s[k] === open) d++
    else if (s[k] === close && --d === 0) return k + 1
  }
  return -1
}

const skipSpace = (s: string, i: number) => { while (s[i] === ' ' || s[i] === '\t' || s[i] === '\n') i++; return i }

export function readMacros(source: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of source.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z]+)\}?\s*(\[\d\])?\s*(?=\{)/g)) {
    const at = m.index + m[0].length, end = group(source, at)
    if (end > 0 && !m[2]) out[m[1]] = source.slice(at + 1, end - 1)
  }
  return out
}

export function math(tex: string, display: boolean, ctx: Context): string {
  const macros: Record<string, string> = {}
  for (const [k, v] of Object.entries(ctx.macros)) macros['\\' + k] = v.replace(/\\xspace\b/g, '')
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, macros, strict: 'ignore', trust: false })
}

function cite(keys: string, cmd: string, ctx: Context): string {
  const items = keys.split(',').map(k => k.trim()).filter(Boolean).map(k => {
    const c = ctx.cites[k]
    if (!c) return `<span class="cite bad" title="Not in the bibliography">${esc(k)}?</span>`
    const label = !c.year ? c.author : cmd.startsWith('citet') ? `${c.author} (${c.year})` : `${c.author}, ${c.year}`
    return `<span class="cite" title="${esc(c.title)}">${esc(label)}</span>`
  })
  return /^citet|^citealp|^citeauthor/.test(cmd) ? items.join('; ') : `(${items.join('; ')})`
}

/** Splits on a separator that is not inside braces or escaped. */
function splitTop(s: string, sep: '&' | '\\\\'): string[] {
  const out: string[] = []
  let d = 0, last = 0
  for (let i = 0; i < s.length; i++) {
    if (sep === '\\\\' && d === 0 && s.startsWith('\\\\', i)) { out.push(s.slice(last, i)); i++; last = i + 1; continue }
    if (s[i] === '\\') { i++; continue }
    if (s[i] === '{') d++
    else if (s[i] === '}') d--
    else if (sep === '&' && s[i] === '&' && d === 0) { out.push(s.slice(last, i)); last = i + 1 }
  }
  out.push(s.slice(last))
  return out
}

function table(src: string, ctx: Context): string {
  const m = /\\begin\{(tabular\*?|tabularx|longtable)\}/.exec(src)
  if (!m) return ''
  let at = m.index + m[0].length
  while (src[at] === '[' || src[at] === '{') { const e = group(src, at); if (e < 0) return ''; at = skipSpace(src, e) }
  const end = src.indexOf(`\\end{${m[1]}}`, at)
  if (end < 0) return ''
  const rows = splitTop(src.slice(at, end), '\\\\').map(r => {
    const rule = /\\(midrule|hline)/.test(r)
    const body = r.replace(/\\(toprule|midrule|bottomrule|hline)(\[[^\]]*\])?/g, '').replace(/\\(cmidrule|cline)(\([a-z]*\))?\{[^}]*\}/g, '').replace(/^\s*\[[^\]]*\]/, '').trim()
    if (!body) return ''
    const cells = splitTop(body, '&').map(c => {
      let span = 1, t = c.trim()
      const mc = /^\\multicolumn\{(\d+)\}/.exec(t)
      if (mc) { span = +mc[1]; const a = group(t, mc[0].length); if (a > 0) t = t.slice(a).replace(/^\{([\s\S]*)\}$/, '$1') }
      return `<td${span > 1 ? ` colspan="${span}"` : ''}>${render(t, ctx)}</td>`
    })
    return `<tr${rule ? ' class="rule"' : ''}>${cells.join('')}</tr>`
  })
  return `<div class="tablewrap"><table>${rows.join('')}</table></div>`
}

function argOf(src: string, cmd: string, base = 0): [number, number] | null {
  const m = new RegExp(`\\\\${cmd}\\s*(\\[[^\\]]*\\])?\\s*(?=\\{)`).exec(src)
  if (!m) return null
  const a = m.index + m[0].length, e = group(src, a)
  return e < 0 ? null : [base + a + 1, base + e - 1]
}

function floatCard(name: string, src: string, from: number, ctx: Context): Pick<Piece, 'html' | 'focus'> {
  const kind = (name === 'landscape' && /\\begin\{(figure|table)/.exec(src)?.[1]) || name.replace('*', '')
  const cap = argOf(src, 'caption', from)
  const label = /\\label\{([^}]*)\}/.exec(src)?.[1]
  const word = kind.startsWith('fig') || kind === 'wrapfigure' ? 'Figure' : /tab/.test(kind) ? 'Table' : kind.startsWith('alg') ? 'Algorithm' : ''
  const figs = [...src.matchAll(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)].map(m => `<img src="${ctx.figures ? ctx.figures[m[1]] ?? '' : `api/figure?path=${encodeURIComponent(m[1])}`}" alt="" loading="lazy">`)
  const body = figs.length ? `<div class="figs">${figs.join('')}</div>` : table(src, ctx) || (cap ? '' : `<pre>${esc(src.slice(0, 1200))}</pre>`)
  const caption = cap ? `<div class="caption"><b>${word} ${esc((label && ctx.refs[label]) ?? '')}</b> ${render(src.slice(cap[0] - from, cap[1] - from), ctx)}</div>` : ''
  return { html: body + caption, focus: cap ?? undefined }
}

const cleanTitle = (s: string) => s.replace(/\\\\\s*/g, ' ')

/** Where the section counters stand when a file begins, read from the outline of the whole paper. */
export function startOf(outline: { file: string; level: number; number: string }[], file: string): Context['start'] {
  const h = outline.find(x => x.file === file && x.number); if (!h) return undefined
  const appendix = /^[A-Z]/.test(h.number), counts = h.number.split('.').map(x => (/^[A-Z]/.test(x) ? x.charCodeAt(0) - 64 : +x))
  counts[h.level - 1]--
  return { counts: [...counts, 0, 0, 0].slice(0, 3), appendix }
}

export type Scan = { pieces: Piece[]; heads: { from: number; level: number; number: string; html: string }[] }

export function scan(src: string, ctx: Context, whole = true): Scan {
  const P: Piece[] = [], heads: Scan['heads'] = []
  let counts = [...(ctx.start?.counts ?? [0, 0, 0])], appendix = ctx.start?.appendix ?? false
  const twin = (from: number, to: number, r?: [number, number]) => (r && (r[0] < from || r[1] > to) ? r : undefined)
  const hide = (from: number, to: number, scope: [number, number], pair?: [number, number]) => { if (to > from) P.push({ from, to, kind: 'hide', scope, pair: twin(from, to, pair ?? scope) }) }
  const html = (from: number, to: number, h: string, scope: [number, number] = [from, to], pair?: [number, number]) => P.push({ from, to, kind: 'html', html: h, scope, pair: twin(from, to, pair ?? scope) })
  const braces = new Map<number, number>()
  /** A block must cover whole lines. If other text shares the line, fall back to inline. */
  const block = (from: number, to: number, h: string, cls: string, focus?: [number, number]) => {
    let a = from, b = to
    while (a > 0 && src[a - 1] !== '\n' && /\s/.test(src[a - 1])) a--
    while (b < src.length && src[b] !== '\n' && /\s/.test(src[b])) b++
    const whole = (a === 0 || src[a - 1] === '\n') && (b === src.length || src[b] === '\n')
    P.push(whole ? { from: a, to: b, kind: 'block', html: h, cls, scope: [a, b], focus } : { from, to, kind: 'html', html: h, cls, scope: [from, to], focus })
  }

  let start = 0, end = src.length
  if (whole) {
    const doc = src.indexOf('\\begin{document}')
    if (doc >= 0) {
      start = doc + 16
      const title = argOf(src.slice(0, start), 'title')
      block(0, start, title ? `<h1>${render(cleanTitle(src.slice(...title)), ctx)}</h1>` : 'Preamble', title ? 'front' : 'fold')
      const close = src.indexOf('\\end{document}', start)
      if (close >= 0) { end = close; block(close, src.trimEnd().length, '', 'fold') }
    }
  }

  const walk = (i: number, stop: number) => {
    while (i < stop) {
      const c = src[i]
      if (c === '%') {
        let e = src.indexOf('\n', i); if (e < 0 || e > stop) e = stop
        html(i, e, '<span class="remark" title="LaTeX comment">%</span>'); i = e; continue
      }
      if (c === '$') {
        const two = src[i + 1] === '$', d = two ? '$$' : '$'
        let e = i + d.length
        while (e < stop && !src.startsWith(d, e)) e += src[e] === '\\' ? 2 : 1
        if (e >= stop) { i++; continue }
        const h = math(src.slice(i + d.length, e), two, ctx); e += d.length
        if (two) block(i, e, h, 'eq'); else html(i, e, h)
        i = e; continue
      }
      if (c === '~') { html(i, i + 1, '&nbsp;'); i++; continue }
      if (c === '{') { const g = group(src, i, stop); if (g > 0) braces.set(g - 1, i); hide(i, i + 1, [i, i + 1], g > 0 ? [i, g] : undefined); i++; continue }
      if (c === '}') { const g = braces.get(i); hide(i, i + 1, [i, i + 1], g === undefined ? undefined : [g, i + 1]); i++; continue }
      if (src.startsWith('---', i)) { html(i, i + 3, '—'); i += 3; continue }
      if (src.startsWith('--', i)) { html(i, i + 2, '–'); i += 2; continue }
      if (src.startsWith('``', i)) { html(i, i + 2, '“'); i += 2; continue }
      if (src.startsWith("''", i)) { html(i, i + 2, '”'); i += 2; continue }
      if (c !== '\\') { i++; continue }

      const m = /^\\([A-Za-z]+)\*?|^\\([\s\S])/.exec(src.slice(i, i + 60))
      if (!m) { i++; continue }
      const cmd = m[1] ?? m[2], after = i + m[0].length
      const star = m[0].endsWith('*')
      const opt = src[after] === '[' ? group(src, after, stop) : after
      const a = opt > 0 ? opt : after
      const e = src[a] === '{' ? group(src, a, stop) : -1

      if (cmd === '[' || cmd === '(') {
        const d = cmd === '[' ? '\\]' : '\\)', x = src.indexOf(d, after)
        if (x < 0 || x >= stop) { i = after; continue }
        const h = math(src.slice(after, x), cmd === '[', ctx)
        if (cmd === '[') block(i, x + 2, h, 'eq'); else html(i, x + 2, h)
        i = x + 2; continue
      }
      if (cmd === '\\') { const x = src[after] === '[' ? opt : after; html(i, x, whole ? ' ' : '<br>'); i = x; continue }
      if (cmd === 'begin' && e > 0) {
        const name = src.slice(a + 1, e - 1), tail = `\\end{${name}}`
        const x = src.indexOf(tail, e)
        if (x < 0 || x >= stop) { if (!whole) hide(i, e, [i, e]); i = e; continue }
        const y = x + tail.length
        if (MATH_ENV.test(name)) {
          const inner = src.slice(e, x), label = /\\label\{([^}]*)\}/.exec(inner)?.[1]
          const star = name.endsWith('*') ? '*' : '', wrap = name.startsWith('align') ? 'aligned' : name.startsWith('gather') ? 'gathered' : ''
          const t = inner.replace(/\\label\{[^}]*\}/g, '').replace(/\\(nonumber|notag)\b/g, '').trim()
          const num = !star && label && ctx.refs[label] ? `<span class="eqno">(${esc(ctx.refs[label])})</span>` : ''
          block(i, y, math(wrap ? `\\begin{${wrap}}${t}\\end{${wrap}}` : t, true, ctx) + num, 'eq'); i = y; continue
        }
        if (FLOAT_ENV.test(name)) { const f = floatCard(name, src.slice(i, y), i, ctx); block(i, y, f.html!, 'card', f.focus); i = y; continue }
        if (name === 'abstract') { P.push({ from: i, to: i, kind: 'line', cls: 'h2' }); html(i, e, 'Abstract', [i, e], [i, y]); heads.push({ from: i, level: 1, number: '', html: 'Abstract' }) }
        else {
          // Lists, quotes, centring: keep the text, drop the wrapper and any arguments.
          let z = e; while (src[z] === '[') { const g = group(src, z, stop); if (g < 0) break; z = g }
          hide(i, z, [i, z], [i, y]); walk(z, x); hide(x, y, [x, y], [i, y]); i = y; continue
        }
        walk(e, x); hide(x, y, [x, y], [i, y]); i = y; continue
      }
      if (cmd === 'end' && e > 0 && !whole) { hide(i, e, [i, e]); i = e; continue }
      if (cmd in HEAD && e > 0) {
        const lv = HEAD[cmd]
        if (!star) { counts[lv - 1]++; counts = counts.map((n, k) => (k >= lv ? 0 : n)) }
        const top = appendix ? String.fromCharCode(64 + counts[0]) : String(counts[0])
        const num = star ? '' : [top, ...counts.slice(1, lv)].join('.')
        P.push({ from: i, to: i, kind: 'line', cls: 'h' + (lv + 1) })
        html(i, a + 1, num ? `<span class="num">${num}</span>` : '', [i, e])
        walk(a + 1, e - 1); hide(e - 1, e, [i, e])
        heads.push({ from: i, level: lv, number: num, html: render(src.slice(a + 1, e - 1), ctx) })
        i = e; continue
      }
      if ((cmd === 'paragraph' || cmd === 'subparagraph') && e > 0) {
        hide(i, a + 1, [i, e]); P.push({ from: a + 1, to: e - 1, kind: 'mark', cls: 'b' }); walk(a + 1, e - 1); hide(e - 1, e, [i, e]); i = e; continue
      }
      if (cmd in STYLE && e > 0) {
        hide(i, a + 1, [i, e]); if (STYLE[cmd] && e - 1 > a + 1) P.push({ from: a + 1, to: e - 1, kind: 'mark', cls: STYLE[cmd] })
        walk(a + 1, e - 1); hide(e - 1, e, [i, e]); i = e; continue
      }
      if (cmd === 'textcolor' && e > 0) {
        const f = src[e] === '{' ? group(src, e, stop) : -1
        if (f > 0) { hide(i, e + 1, [i, f]); P.push({ from: e + 1, to: f - 1, kind: 'mark', cls: 'todo' }); walk(e + 1, f - 1); hide(f - 1, f, [i, f]); i = f; continue }
      }
      if (/^cite/.test(cmd) && e >= 0) { html(i, e, cite(src.slice(a + 1, e - 1), cmd, ctx)); i = e; continue }
      if (/^cite/.test(cmd) && src[a] === '[') { const b2 = group(src, a, stop), e2 = b2 > 0 ? group(src, b2, stop) : -1; if (e2 > 0) { html(i, e2, cite(src.slice(b2 + 1, e2 - 1), cmd, ctx)); i = e2; continue } }
      if (/^(ref|eqref|autoref|cref|Cref|pageref)$/.test(cmd) && e > 0) {
        const n = src.slice(a + 1, e - 1).split(',').map(k => ctx.refs[k.trim()] ?? '??').join(', ')
        html(i, e, `<span class="ref">${esc(cmd === 'eqref' ? `(${n})` : n)}</span>`); i = e; continue
      }
      if (cmd === 'label' && e > 0) { hide(i, e, [i, e]); i = e; continue }
      if (cmd === 'footnote' && e > 0) { html(i, e, `<span class="foot">note: ${render(src.slice(a + 1, e - 1), ctx)}</span>`); i = e; continue }
      if (cmd === 'url' && e > 0) { html(i, e, `<span class="tt">${esc(src.slice(a + 1, e - 1))}</span>`); i = e; continue }
      if (cmd === 'href' && e > 0 && src[e] === '{') { const f = group(src, e, stop); if (f > 0) { html(i, f, render(src.slice(e + 1, f - 1), ctx)); i = f; continue } }
      if (cmd === 'includegraphics' && e > 0) { block(i, e, floatCard('', src.slice(i, e), i, ctx).html!, 'card'); i = e; continue }
      if (cmd === 'item') { html(i, a, '<span class="bullet">•</span>'); i = a; continue }
      if (cmd === 'bibliography' && e > 0) { P.push({ from: i, to: i, kind: 'line', cls: 'h2' }); html(i, e, 'References'); i = e; continue }
      if ((cmd === 'input' || cmd === 'include') && e > 0) { html(i, e, `<span class="chip" data-open="${esc(src.slice(a + 1, e - 1))}">${esc(src.slice(a + 1, e - 1))}</span>`); i = e; continue }
      if (cmd === 'twocolumn' && src[after] === '[') {
        // Conference front matter: \twocolumn[ title, authors, affiliations ]
        const x = group(src, after, stop)
        if (x > 0) {
          const t = src.slice(i, x), ti = argOf(t, 'icmltitle') ?? argOf(t, 'title')
          const who = [...t.matchAll(/\\icmlauthor\{/g)].map(k => { const g = k.index + k[0].length - 1; return render(t.slice(g + 1, group(t, g) - 1), ctx) })
          block(i, x, `<h1>${ti ? render(cleanTitle(t.slice(...ti)), ctx) : 'Title'}</h1><p>${who.join(', ')}</p>`, 'front', ti ? [i + ti[0], i + ti[1]] : undefined)
          i = x; continue
        }
      }
      if (cmd === 'vskip') { const v = /^\\vskip\s*-?[\d.]+\s*[a-z\\]+/.exec(src.slice(i, i + 40)); const x = i + (v?.[0].length ?? 6); hide(i, x, [i, x]); i = x; continue }
      if (cmd in ACCENT && !(cmd.length === 1 && /[a-zA-Z]/.test(cmd) && src[after] !== '{')) {
        const br = src[after] === '{', ch = br ? src.slice(after + 1, group(src, after) - 1) : src[after]
        const x = br ? group(src, after) : after + 1
        if (x > 0 && ch) { html(i, x, esc((ch.replace(/^\\([ij])$/, '$1') + ACCENT[cmd]).normalize('NFC'))); i = x; continue }
      }
      if (cmd === 'appendix') { appendix = true; counts = [0, 0, 0] }
      if (cmd in ctx.macros) {
        const x = src.startsWith('{}', after) ? after + 2 : after
        const body = ctx.macros[cmd]
        // A macro that mentions itself would never end.
        html(i, x, body.includes('\\' + cmd) ? esc(body) : render(body, ctx)); i = x; continue
      }
      if (cmd in SYMBOL) { html(i, after, esc(SYMBOL[cmd])); i = after; continue }
      if (cmd in DROP) {
        let x = after
        for (let n = DROP[cmd]; n > 0; n--) { const s = skipSpace(src, x); const g = src[s] === '{' ? group(src, s, stop) : -1; if (g < 0) break; x = g }
        hide(i, x, [i, x]); i = x; continue
      }
      P.push({ from: i, to: after, kind: 'mark', cls: 'raw' }); i = after
    }
  }
  walk(start, end)
  if (whole) layout(src, P, start, end)
  P.sort((x, y) => x.from - y.from || y.to - x.to)
  return { pieces: P, heads }
}

/** One sentence per line in the source should still read as a paragraph. */
function layout(src: string, P: Piece[], start: number, end: number) {
  const solid = P.filter(p => p.kind === 'hide' || p.kind === 'html' || p.kind === 'block').sort((a, b) => a.from - b.from || b.to - a.to)
  const lined = new Set(P.filter(p => p.kind === 'line').map(p => src.lastIndexOf('\n', p.from - 1) + 1))
  // A hidden line takes its line break along, so the next line's style must start where the hidden one did.
  const gone = new Map<number, number>()
  let prevText = false, k = 0, at = start === 0 ? 0 : src.indexOf('\n', start) + 1
  while (at > 0 || start === 0) {
    if (at >= end || at < 0) break
    let to = src.indexOf('\n', at); if (to < 0) to = src.length
    while (k < solid.length && solid[k].to <= at) k++
    const over = solid[k] && solid[k].from <= at && solid[k].to >= to && to > at ? solid[k] : null
    let kind: 'blank' | 'text' | 'own' | 'gone' = 'text'
    if (!src.slice(at, to).trim()) kind = 'blank'
    else if (over && over.kind === 'block') kind = 'own'
    else if (lined.has(at)) kind = 'own'
    else {
      // Gone: everything on the line is hidden markup.
      let x = at, seen = false
      for (let j = k; j < solid.length && solid[j].from < to; j++) {
        if (solid[j].to <= x) continue
        if (src.slice(x, solid[j].from).trim()) { seen = true; break }
        if (solid[j].kind !== 'hide') { seen = true; break }
        x = solid[j].to
      }
      if (!seen && !src.slice(x, to).trim()) kind = 'gone'
      else if (/^\s*\\item\b/.test(src.slice(at, to))) { prevText = false; P.push({ from: at, to: at, kind: 'line', cls: 'li' }) }
    }
    if (kind === 'gone') { const scope: [number, number] = [at, to]; P.push({ from: at, to: Math.min(to + 1, src.length), kind: 'hide', scope }); gone.set(to + 1, gone.get(at) ?? at) }
    else {
      if (kind === 'text' && prevText) P.push({ from: at - 1, to: at, kind: 'join' })
      if (kind === 'blank') P.push({ from: at, to: at, kind: 'line', cls: 'gap' })
      prevText = kind === 'text'
    }
    if (kind === 'gone') prevText = prevText && false
    if (to >= src.length) break
    at = to + 1
  }
  for (const p of [...P]) if (p.kind === 'line') { const first = gone.get(src.lastIndexOf('\n', p.from - 1) + 1); if (first !== undefined) P.push({ ...p, from: first, to: first }) }
}

/**
 * Typing and deleting happen on the page, where markup is out of sight. This adjusts one edit so it cannot
 * break markup the writer does not see. Only for text whose source is not open.
 */
export function guard(src: string, pieces: Piece[], from: number, to: number, insert: string, typed: boolean) {
  // On the page a percent sign is a percent sign, not the start of a comment.
  if (typed && /^[%&#_]$/.test(insert)) insert = '\\' + insert
  // Text typed at the edge of a figure or table goes on its own line, and nothing goes outside the document.
  const card = from === to && insert.trim() ? pieces.find(p => p.kind === 'block' && (p.to === from || p.from === from)) : undefined
  let tail = ''
  if (card && (from === 0 || (card.to === from && src.startsWith('\\end{document}', card.from)))) return { changes: [], caret: from }
  if (card) if (card.to === from) insert = '\n' + insert; else tail = '\n'
  // Nothing may slide into a LaTeX comment, where it would disappear.
  const remark = pieces.find(p => p.kind === 'html' && p.to === from && src[p.from] === '%')
  if (remark && from === to && insert[0] !== '\n') from = to = remark.from
  else if (remark && src[from] === '\n' && to > from) from++
  // Keep one half of a pair when the other half stays.
  const parts: [number, number][] = []
  let at = from
  for (const p of pieces) {
    if (!p.pair || p.from >= to || p.to <= at || (p.pair[0] >= from && p.pair[1] <= to)) continue
    if (p.from > at) parts.push([at, p.from])
    at = Math.min(p.to, to)
  }
  if (to > at || !parts.length) parts.push([at, to])
  let caret = 0
  const changes = parts.map(([a, b], i) => {
    let text = i ? '' : insert
    // "\name" followed by a letter would become another command.
    if (/^[A-Za-z]/.test(text || (src[b] ?? '')) && /\\[A-Za-z]+$/.test(src.slice(Math.max(0, a - 60), a)) && pieces.some(p => p.to === a && (p.kind === 'html' || p.kind === 'hide'))) text = '{}' + text
    if (!i) caret = a + text.length
    return { from: a, to: b, insert: i ? text : text + tail }
  })
  return { changes, caret }
}

/** Renders a LaTeX snippet to HTML with the same rules the editor uses. */
export function render(src: string, ctx: Context): string {
  const { pieces } = scan(src, ctx, false)
  const opens = new Map<number, string[]>(), closes = new Map<number, number>()
  const cuts: Piece[] = []
  let edge = 0
  for (const p of pieces) {
    if (p.kind === 'mark') { opens.set(p.from, [...(opens.get(p.from) ?? []), p.cls!]); closes.set(p.to, (closes.get(p.to) ?? 0) + 1) }
    else if (p.kind === 'hide' || p.kind === 'html' || p.kind === 'block') if (p.from >= edge) { cuts.push(p); edge = p.to }
  }
  let out = '', i = 0, c = 0
  while (i <= src.length) {
    out += '</span>'.repeat(closes.get(i) ?? 0)
    for (const cls of opens.get(i) ?? []) out += `<span class="${cls}">`
    if (i === src.length) break
    if (cuts[c]?.from === i) { out += cuts[c].html ?? ''; i = Math.max(cuts[c].to, i); c++; continue }
    out += src[i] === '\n' ? (src[i + 1] === '\n' ? '<br><br>' : ' ') : esc(src[i])
    i++
  }
  return out
}
