import { gunzipSync, unzipSync } from 'fflate'
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export const ARCHIVE = /\.(zip|tar|tgz|tar\.gz|gz)$/i

export const inside = (dir: string, path: string) => {
  const full = existsSync(path) ? realpathSync(path) : resolve(path)
  return full === dir || full.startsWith(dir + sep)
}

function untar(d: Uint8Array): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {}, text = (a: number, n: number) => Buffer.from(d.subarray(a, a + n)).toString('utf8').replace(/\0[\s\S]*$/, '')
  let long = ''
  for (let at = 0; at + 512 <= d.length && d[at];) {
    const size = parseInt(text(at + 124, 12).trim() || '0', 8), kind = text(at + 156, 1) || '0', prefix = text(at + 257, 5) === 'ustar' ? text(at + 345, 155) : ''
    if (!(size >= 0)) throw new Error('This archive is damaged.')
    const name = long || (prefix ? prefix + '/' : '') + text(at, 100), data = d.subarray(at + 512, at + 512 + size)
    long = kind === 'L' ? text(at + 512, size) : kind === 'x' ? /\d+ path=([^\n]+)\n/.exec(text(at + 512, size))?.[1] ?? '' : ''
    if (kind === '0') out[name] = data
    at += 512 + Math.ceil(size / 512) * 512
  }
  return out
}

export const isTar = (d: Uint8Array) => Buffer.from(d.subarray(257, 262)).toString() === 'ustar'
export const starts = (d: Uint8Array, s: string) => Buffer.from(d.subarray(0, s.length)).toString('latin1') === s

/** The files in a .zip, .tar or .tar.gz, or null when it is not an archive. arXiv gives a single paper as a gzipped .tex. */
export function openArchive(d: Uint8Array): Record<string, Uint8Array> | null {
  if (starts(d, 'PK')) return unzipSync(d)
  if (starts(d, '\x1f\x8b')) { const inner = gunzipSync(d); return isTar(inner) ? untar(inner) : { 'main.tex': inner } }
  return isTar(d) ? untar(d) : null
}

/**
 * Writes an archive into a folder. Nothing may land outside it, and a paper inside a single folder moves up.
 * Hidden files and instructions for AI tools stay out: those tools would follow them, whoever sent the archive.
 */
export function spill(files: Record<string, Uint8Array>, dir: string) {
  const all = Object.entries(files).filter(([n]) => !n.endsWith('/') && !/(^|\/)(__MACOSX\/|\.(?!\.?\/)|(CLAUDE|AGENTS|GEMINI)(\.\w+)*\.md$)/i.test(n)).map(([n, d]) => [n.replace(/^(\.\/)+/, ''), d] as const)
  if (all.some(([n]) => !inside(dir, resolve(dir, n)))) throw new Error('This archive has files that point outside its own folder.')
  const top = all[0]?.[0].split('/')[0] + '/', strip = all.length > 0 && all.every(([n]) => n.startsWith(top)) ? top.length : 0
  for (const [n, d] of all) { const to = join(dir, n.slice(strip)); mkdirSync(dirname(to), { recursive: true }); writeFileSync(to, d) }
}

