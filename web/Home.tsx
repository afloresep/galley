import { useCallback, useEffect, useState } from 'react'
import type { Listed } from '../shared/types.ts'
import { api } from './api.ts'

type Folder = { path: string; parent: string | null; folders: string[]; drafts: string[] }
type Chosen = { path: string; context: string | null }
const join = (dir: string, name: string) => dir.replace(/\/$/, '') + '/' + name
const Icon = ({ d }: { d: string }) => <svg viewBox="0 0 16 16" aria-hidden="true"><path d={d} /></svg>
const FOLDER = 'M2 4.2c0-.7.5-1.2 1.2-1.2h3l1.5 1.8h5.1c.7 0 1.2.5 1.2 1.2v5.8c0 .7-.5 1.2-1.2 1.2H3.2c-.7 0-1.2-.5-1.2-1.2z', PAGE = 'M4 2h5.5L12 4.5V14H4zM6 7h4M6 9.5h4'

export function Home() {
  const [papers, setPapers] = useState<Listed[] | null>(null)
  const [picking, setPicking] = useState<'draft' | 'context' | null>(null)
  const [chosen, setChosen] = useState<Chosen | null>(null)
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [over, setOver] = useState(false)
  const failed = useCallback((e: unknown) => { setBusy(''); setError((e as Error).message) }, [])
  useEffect(() => { document.title = 'Galley'; void api<{ papers: Listed[] }>('GET', '/home').then(r => setPapers(r.papers)).catch(failed) }, [])

  const choose = async (path: string) => {
    setPicking(null); setError('')
    try { const r = await api<{ context: string | null }>('GET', '/suggest?path=' + encodeURIComponent(path)); setChosen({ path, context: r.context }) } catch (e) { failed(e) }
  }
  const upload = async (f: File | undefined) => {
    if (!f) return
    if (!/\.zip$/i.test(f.name)) return setError('Drop a .zip of the LaTeX folder. For a folder or a .tex file, use Choose from disk.')
    setError(''); setBusy('Saving ' + f.name)
    try {
      const r = await fetch('api/upload?name=' + encodeURIComponent(f.name), { method: 'POST', body: f }), j = await r.json()
      if (!r.ok) throw new Error(j.error)
      setBusy(''); await choose(j.path)
    } catch (e) { failed(e) }
  }
  const open = async (c: Chosen) => {
    setError(''); setBusy('Opening the paper')
    try { const r = await api<{ id: string }>('POST', '/open', { path: c.path, context: c.context }); location.href = `p/${r.id}/` } catch (e) { failed(e) }
  }

  return (
    <div className={'home' + (over ? ' over' : '')} onDragOver={e => { e.preventDefault(); setOver(true) }} onDragLeave={e => { if (e.currentTarget === e.target) setOver(false) }} onDrop={e => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files[0]) }}>
      <main>
        <h1>Papers</h1>
        <div className="new">
          <button className="btn main" onClick={() => { setChosen(null); setPicking('draft') }}>Choose from disk</button>
          <label className="btn line">Upload a zip<input type="file" accept=".zip" onChange={e => { void upload(e.target.files?.[0]); e.target.value = '' }} /></label>
          <span className="dim">or drop a zip anywhere on this page</span>
        </div>
        {error && <p className="wrong" role="alert">{error}</p>}
        {busy && <p className="dim" role="status">{busy}</p>}

        {chosen && !busy && <section className="setup" aria-label="New paper">
          <dl>
            <dt>Draft</dt><dd>{chosen.path}</dd><button className="btn" onClick={() => setPicking('draft')}>Change</button>
            <dt>Results folder</dt><dd>{chosen.context ?? 'Only the draft itself'}</dd><button className="btn" onClick={() => setPicking('context')}>{chosen.context ? 'Change' : 'Choose'}</button>
          </dl>
          <p className="dim">Models read the results folder to check numbers. They cannot change anything in it.</p>
          <div className="new"><button className="btn main" onClick={() => void open(chosen)}>Open paper</button>{chosen.context && <button className="btn" onClick={() => setChosen({ ...chosen, context: null })}>Use only the draft</button>}<button className="btn" onClick={() => setChosen(null)}>Cancel</button></div>
        </section>}

        {papers && papers.length > 0 && <ul className="papers">{papers.map(p => <li key={p.id}>
          <a href={p.there ? `p/${p.id}/` : undefined}><b>{p.name}</b><span>{p.there ? p.path : `Not found: ${p.path}`}</span>{p.waiting > 0 && <span className="held">{p.waiting} {p.waiting === 1 ? 'comment waits' : 'comments wait'} for internet</span>}</a>
          {p.there && <button className="btn" title={'Models can read ' + p.context} onClick={() => setChosen({ path: p.path, context: p.context })}>Results folder</button>}
          <button className="btn" title="Takes it off this list. The files stay." onClick={() => void api<Listed[]>('DELETE', '/papers/' + p.id).then(setPapers).catch(failed)}>Remove</button>
        </li>)}</ul>}
        {papers?.length === 0 && !chosen && <p className="dim">Papers you open are listed here, with their comments and history.</p>}
      </main>
      {picking && <Browser kind={picking} from={picking === 'context' ? chosen?.context ?? chosen?.path : chosen?.path} onClose={() => setPicking(null)} onPick={path => { if (picking === 'draft') void choose(path); else { setPicking(null); setChosen(c => c && { ...c, context: path }) } }} />}
    </div>
  )
}

/** Browses this computer's folders. A web page cannot learn a file's real location from the system's own dialog. */
function Browser({ kind, from, onPick, onClose }: { kind: 'draft' | 'context'; from?: string; onPick: (path: string) => void; onClose: () => void }) {
  const [at, setAt] = useState<Folder | null>(null), [error, setError] = useState('')
  const go = (path: string) => { void api<Folder>('GET', '/browse?path=' + encodeURIComponent(path)).then(f => { setAt(f); setError('') }).catch(e => setError(e.message)) }
  useEffect(() => { go(from ?? '') }, [])
  const tex = at?.drafts.some(d => d.endsWith('.tex'))
  return (
    <dialog className="browser" aria-label={kind === 'draft' ? 'Choose a draft' : 'Choose the results folder'} ref={d => { if (d && !d.open) d.showModal() }} onClose={onClose}>
      <form onSubmit={e => { e.preventDefault(); go(String(new FormData(e.currentTarget).get('path'))) }}><input key={at?.path} name="path" defaultValue={at?.path} aria-label="Folder" spellCheck={false} autoComplete="off" /></form>
      {error && <p className="wrong" role="alert">{error}</p>}
      <div className="entries">
        {at?.parent && <button onClick={() => go(at.parent!)}><Icon d="M8 13V4M4.5 7.5 8 4l3.5 3.5" />Up one folder</button>}
        {kind === 'draft' && at?.drafts.map(n => <button key={n} className="pickable" onClick={() => onPick(join(at.path, n))}><Icon d={PAGE} />{n}</button>)}
        {at?.folders.map(n => <button key={n} onClick={() => go(join(at.path, n))}><Icon d={FOLDER} />{n}</button>)}
        {at && !at.folders.length && !at.drafts.length && <p className="empty">Nothing here.</p>}
      </div>
      <div className="choose"><span className="dim">{kind === 'draft' ? (tex ? 'Pick the main .tex file.' : 'Go to the paper and pick its main .tex file or a zip.') : 'Go into the folder and press Use this folder.'}</span><span className="gap" /><button className="btn" onClick={onClose}>Cancel</button>{kind === 'context' && <button className="btn main" disabled={!at} onClick={() => onPick(at!.path)}>Use this folder</button>}</div>
    </dialog>
  )
}
