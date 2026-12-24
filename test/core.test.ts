import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { strToU8, zipSync } from 'fflate'
import { bringIn, faithful } from '../server/convert.ts'
import { openProject, outline, readSource, writeSource } from '../server/project.ts'
import { flatten, readComments } from '../server/review.ts'
import { place, placeAll, changesOf, wordDiff } from '../shared/edits.ts'
import { guard, readMacros, render, scan, startOf } from '../shared/latex.ts'

const ctx = {
  macros: readMacros('\\newcommand{\\tool}{Galley\\xspace}\n\\newcommand{\\tbd}{\\textcolor{red}{\\textbf{TBD}}}'),
  cites: { a: { author: 'Song et al.', year: '2026', title: 'T' } },
  refs: { 'fig:x': '2' },
}

test('an edit is found when the model reflowed the line breaks, nearest match first', () => {
  const src = 'One two\nthree. Later one two three.'
  assert.deepEqual(place(src, { old: 'One two three.', new: 'x' }), { old: 'One two\nthree.', new: 'x', from: 0, to: 14 })
  assert.equal(place('a b a b', { old: 'a b', new: '' }, 4)?.from, 4)
  assert.equal(place(src, { old: 'missing', new: 'x' }), null)
})

test('overlapping or missing edits reject the whole suggestion', () => {
  assert.equal(placeAll('abc def', [{ old: 'abc', new: 'x' }, { old: 'bc def', new: 'y' }], 0), null)
  assert.equal(placeAll('abc def', [{ old: 'abc', new: 'x' }, { old: 'zzz', new: 'y' }], 0), null)
})

test('word diff rebuilds both sides and keeps commands whole', () => {
  const a = 'We show \\textbf{two words} in \\citep{a, b} for all of the tasks here.', b = 'We show \\textbf{two words} in \\citep{a, c} for all tasks here.'
  const parts = wordDiff(a, b)
  assert.equal(parts.filter(p => p.kind !== 'ins').map(p => p.text).join(' '), a)
  assert.equal(parts.filter(p => p.kind !== 'del').map(p => p.text).join(' '), b)
  assert.ok(parts.some(p => p.kind === 'del' && p.text === '\\citep{a, b}'))
})

test('accepting an edit touches only the words that change', () => {
  const p = { old: 'We wrap models in\nspecialized harnesses here.', new: 'We embed base models in\nspecialized harnesses.', from: 10, to: 10 + 46 }
  const all = changesOf(p); let text = ' '.repeat(10) + p.old
  for (const c of [...all].reverse()) text = text.slice(0, c.from) + c.insert + text.slice(c.to)
  assert.equal(text, ' '.repeat(10) + p.new)
  const kept = 10 + p.old.indexOf('models in'); assert.ok(all.every(c => c.to <= kept || c.from >= kept + 9))
})

test('snippets render like the page', () => {
  assert.equal(render('\\tool beats \\emph{A*} by 10\\% \\citep{a} (Figure~\\ref{fig:x})', ctx),
    'Galley beats <span class="i">A*</span> by 10% (<span class="cite" title="T">Song et al., 2026</span>) (Figure&nbsp;<span class="ref">2</span>)')
  assert.match(render('\\tbd', ctx), /TBD/)
  assert.equal(render('Sep\\\'{u}lveda <b>', ctx), 'Sepúlveda &lt;b&gt;')
})

test('source lines of one paragraph join, headings and blank lines stay', () => {
  const src = '\\documentclass{a}\n\\begin{document}\n\\section{Intro}\n\\label{s}\nOne.\nTwo.\n\nThree.\n\\end{document}\n'
  const { pieces, heads } = scan(src, ctx)
  const joins = pieces.filter(p => p.kind === 'join')
  assert.equal(joins.length, 1)
  assert.equal(src.slice(joins[0].from - 4, joins[0].to + 4), 'One.\nTwo.')
  assert.deepEqual(heads.map(h => [h.number, h.html]), [['1', 'Intro']])
})

test('editing the page never breaks markup that is out of sight', () => {
  const edit = (src: string, cut: string, insert = '', typed = false) => {
    const from = src.indexOf(cut), to = from + cut.length, g = guard(src, scan(src, ctx, false).pieces, from, to, insert, typed)
    return [...g.changes].reverse().reduce((s, c) => s.slice(0, c.from) + c.insert + s.slice(c.to), src)
  }
  assert.equal(edit('one \\textbf{two three} four', 'one \\textbf{two '), '\\textbf{three} four')
  assert.equal(edit('one \\textbf{two three} four', 'three} fo', 'x'), 'one \\textbf{two x}ur')
  assert.equal(edit('one \\textbf{two} four', '\\textbf{two} '), 'one four')
  assert.equal(edit('\\tool beats', ' '), '\\tool{}beats')
  const table = 'a\n\\begin{table}\nx\n\\end{table}\nb', end = table.length - 2
  assert.deepEqual(guard(table, scan(table, ctx, false).pieces, end, end, 'z', true).changes, [{ from: end, to: end, insert: '\nz' }])
  assert.equal(edit('ten  of', ' ', '%', true), 'ten\\% of')
})

test('a zip opens as a paper, numbered across its files, and opening it again keeps the work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'galley-')), zip = join(dir, 'p.zip')
  const files = { 'p/main.tex': '\\documentclass{a}\n\\begin{document}\n\\input{one}\n\\appendix\n\\input{two}\n\\end{document}\n', 'p/one.tex': '\\section{A}\n\\section{B}\n', 'p/two.tex': '\\section{C}\n\\subsection{D}\n' }
  writeFileSync(zip, zipSync(Object.fromEntries(Object.entries(files).map(([k, v]) => [k, strToU8(v)]))))
  const p = await openProject(zip), heads = outline(p, ctx)
  assert.deepEqual(heads.map(h => h.number), ['1', '2', 'A', 'A.1'])
  assert.deepEqual(scan(files['p/two.tex'], { ...ctx, start: startOf(heads, 'two.tex') }).heads.map(h => h.number), ['A', 'A.1'])
  writeFileSync(join(p.dir, 'one.tex'), 'mine')
  assert.equal(readFileSync(join((await openProject(zip)).dir, 'one.tex'), 'utf8'), 'mine')
})

test('comments from a review copy land on their words, without showing private LaTeX comments', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'galley-'))
  writeFileSync(join(dir, 'main.tex'), '\\documentclass{a}\n\\begin{document}\n\\input{one}\nLast words.\n\\end{document}\n')
  writeFileSync(join(dir, 'one.tex'), 'First 10\\% here. % secret note\nSecond sentence.\n')
  const p = await openProject(dir), { text, parts } = flatten(p)
  assert.ok(!text.includes('secret') && text.indexOf('Second') < text.indexOf('Last'))
  const quote = 'here. %            \nSecond', at = text.indexOf(quote), part = parts.findLast(x => x.at <= at)!
  assert.ok(at > 0 && part.file === 'one.tex')
  const note = (id: string, q: string) => ({ id, file: 'one.tex', from: at - part.at + part.from, to: 0, quote: q, text: 'why?', at: 1 })
  writeSource(p, 'one.tex', 'New start. ' + readSource(p, 'one.tex').text)
  const r = readComments(p, { galley: 'comments', by: 'Ana', comments: [note('aaaaaaaa', quote), note('bbbbbbbb', 'gone')] }, new Map())
  assert.equal(r.threads[0].quote, 'here. % secret note\nSecond')
  assert.deepEqual([r.lost, r.threads[0].rounds[0].by, r.threads[0].rounds[0].replies.length], [1, 'Ana', 0])
  assert.equal(readComments(p, { galley: 'comments', by: 'Ana', comments: [note('aaaaaaaa', quote)] }, new Map([['aaaaaaaa', r.threads[0]]])).old, 1)
})

test('a handed-in file becomes a paper, and the same file again gives the same paper', async () => {
  process.env.GALLEY_DIR = mkdtempSync(join(tmpdir(), 'galley-'))
  const md = Buffer.from('# Results\n\nWe reach 95% with $x^2$.\n'), a = await bringIn('notes.md', md), b = await bringIn('notes.md', md)
  assert.match(readFileSync(a.path, 'utf8'), /\\section\{Results\}[\s\S]*95\\%/)
  assert.deepEqual([b.path, b.again], [a.path, true])
  await assert.rejects(bringIn('photo.xyz', Buffer.from([0, 1, 2])), /cannot read/)
})

test('a page a model rewrote is kept only if the words are still there', () => {
  const page = 'We tested the method on 100 molecules and it reached 95 percent accuracy on the held out set of targets.'
  assert.ok(faithful(page, page.replace('95 percent', '$95$ percent'), page).ok)
  assert.ok(!faithful(page, 'The method works very well and beats every other approach by a wide margin in our study.', page).ok)
  assert.ok(!faithful(page, page + ' \\begin{table}', page).ok)
})
