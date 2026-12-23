import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import worker from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { useEffect, useRef, useState } from 'react'
import type { Build } from '../shared/types.ts'
import { api } from './api.ts'

pdfjs.GlobalWorkerOptions.workerSrc = worker

export type Spot = { page: number; x: number; y: number; w: number; h: number; at: number }

/** The compiled paper. Keeps its place across rebuilds. Double-click goes to the source. */
export function Pdf({ build, busy, spot, onRebuild, onSource }: { build: Build | null; busy: boolean; spot: Spot | null; onRebuild: () => void; onSource: (file: string, line: number) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const [doc, setDoc] = useState<pdfjs.PDFDocumentProxy | null>(null)
  const [sizes, setSizes] = useState<[number, number][]>([])
  const [width, setWidth] = useState(0)
  const [problem, setProblem] = useState('')
  const at = build?.pdf ? build.at : 0

  useEffect(() => {
    if (!at) return
    const task = pdfjs.getDocument({ url: `api/pdf?at=${at}` }); let live = true
    void task.promise.then(async d => {
      const s: [number, number][] = []
      for (let i = 1; i <= d.numPages; i++) { const v = (await d.getPage(i)).getViewport({ scale: 1 }); s.push([v.width, v.height]) }
      if (live) { setSizes(s); setDoc(d); setProblem('') }
    }).catch(e => { if (live) setProblem(`Could not show the PDF: ${e.message}`) })
    return () => { live = false; setTimeout(() => void task.destroy(), 4000) }
  }, [at])

  useEffect(() => {
    const el = box.current!; const o = new ResizeObserver(() => setWidth(el.clientWidth - 28)); o.observe(el); return () => o.disconnect()
  }, [])

  useEffect(() => {
    if (!spot || !doc || !width) return
    const page = box.current?.querySelector<HTMLElement>(`[data-page="${spot.page}"]`), size = sizes[spot.page - 1]
    if (page && size) box.current!.scrollTo({ top: page.offsetTop + spot.y * (width / size[0]) - 160, behavior: 'smooth' })
  }, [spot, doc, width, sizes])

  return (
    <section className="pdf" aria-label="PDF">
      <div className="pdfbar">
        <span>{busy ? 'Compiling' : build ? (build.ok ? 'Up to date' : build.pdf ? `${build.errors.length || 'Some'} LaTeX ${build.errors.length === 1 ? 'error' : 'errors'}` : 'Did not compile') : ''}</span>
        <button className="btn" onClick={onRebuild} disabled={busy}>Rebuild</button>
      </div>
      {!busy && build && build.errors.length > 0 && <ul className="errors">{build.errors.slice(0, 4).map((e, i) => <li key={i}><button onClick={() => onSource(e.file, e.line)}>{e.file}:{e.line}</button> {e.text}</li>)}</ul>}
      <div className="pages" ref={box}>
        {!doc && <p className="empty">{busy || !build ? 'Compiling the paper. The first time takes a few seconds.' : build.pdf ? problem || 'Loading' : 'Fix the errors above, then rebuild.'}</p>}
        {doc && width > 0 && sizes.map(([w, h], i) => <Page key={i} doc={doc} n={i + 1} width={width} height={(width / w) * h} scale={width / w} spot={spot?.page === i + 1 ? spot : null} onSource={onSource} />)}
      </div>
    </section>
  )
}

function Page({ doc, n, width, height, scale, spot, onSource }: { doc: pdfjs.PDFDocumentProxy; n: number; width: number; height: number; scale: number; spot: Spot | null; onSource: (file: string, line: number) => void }) {
  const ref = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => { const o = new IntersectionObserver(e => setNear(e[0].isIntersecting), { rootMargin: '900px' }); o.observe(ref.current!); return () => o.disconnect() }, [])
  useEffect(() => {
    if (!near) return
    let task: pdfjs.RenderTask | undefined, live = true
    void doc.getPage(n).then(p => {
      if (!live) return
      const ratio = Math.min(window.devicePixelRatio || 1, 2), v = p.getViewport({ scale: scale * ratio })
      // Drawn off screen first, so a rebuild does not flash white.
      const c = document.createElement('canvas'); c.width = v.width; c.height = v.height
      task = p.render({ canvas: c, viewport: v })
      return task.promise.then(() => { const to = canvas.current; if (live && to) { to.width = c.width; to.height = c.height; to.getContext('2d')!.drawImage(c, 0, 0) } })
    }).catch(() => {})
    return () => { live = false; task?.cancel() }
  }, [doc, n, near, scale])
  return (
    <div className="sheet" ref={ref} data-page={n} style={{ width, height }} title="Double-click to go to this place in the text"
      onMouseDown={e => { if (e.detail > 1) e.preventDefault() }}
      onDoubleClick={async e => { const b = ref.current!.getBoundingClientRect(); const s = await api(`GET`, `/from-pdf?page=${n}&x=${(e.clientX - b.left) / scale}&y=${(e.clientY - b.top) / scale}`); if (s) onSource(s.file, s.line) }}>
      <canvas ref={canvas} />
      {spot && <span key={spot.at} className="spot" style={{ left: spot.x * scale - 4, top: spot.y * scale - 3, width: spot.w * scale + 8, height: Math.max(12, spot.h * scale) + 6 }} />}
    </div>
  )
}
