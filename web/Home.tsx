import { ArrowUp, CloudOff, FileArchive, FileText, FileUp, Folder as FolderIcon, FolderOpen, LoaderCircle, MessageSquare, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Imported, Job, Listed, Model, Pick } from '../shared/types.ts'
import { api, remember, remembered } from './api.ts'
import { ModelPicker } from './Composer.tsx'

type Folder = { path: string; parent: string | null; folders: string[]; drafts: string[] }
/** Where handing in a paper has got to. */
type Step =
  | { at: 'start' }
  | { at: 'busy'; text: string }
  | { at: 'which'; dir: string; mains: string[] }
  | { at: 'pdf'; path: string; name: string; pages: number }
  | { at: 'job'; id: string; name: string; job: Job | null }
  | { at: 'setup'; path: string; context: string | null }
const join = (dir: string, name: string) => dir.replace(/\/$/, '') + '/' + name
const nameOf = (path: string) => path.split('/').pop()!
const short = (path: string) => path.replace(/^\/(home|Users)\/[^/]+/, '~')
const ACCEPT = '.zip,.tar,.gz,.tgz,.tex,.pdf,.docx,.odt,.md,.rst,.org,.html,.epub,.rtf,.typ,.ipynb'
const ago = (t: number) => { const d = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(t).setHours(0, 0, 0, 0)) / 864e5); return d <= 0 ? 'today' : d === 1 ? 'yesterday' : d < 7 ? `${d} days ago` : new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) }

export function Home() {
  const [papers, setPapers] = useState<Listed[] | null>(null), [step, setStep] = useState<Step>({ at: 'start' })
  const [picking, setPicking] = useState<'draft' | 'context' | null>(null), [error, setError] = useState(''), [over, setOver] = useState(false)
  const start = useCallback(() => { setStep({ at: 'start' }); setError('') }, [])
  const failed = useCallback((e: unknown) => { setStep({ at: 'start' }); setError((e as Error).message) }, [])
  useEffect(() => {
    document.title = 'Galley'; void api<{ papers: Listed[] }>('GET', '/home').then(r => setPapers(r.papers)).catch(failed)
    // A PDF that was being rebuilt when the page was closed.
    const left = remembered<{ id: string; name: string } | null>('job', null); if (left) setStep({ at: 'job', ...left, job: null })
  }, [])

  const open = async (path: string, context?: string | null) => {
    setError(''); setStep({ at: 'busy', text: 'Opening the paper' })
    try { const r = await api<{ id: string }>('POST', '/open', { path, context }); location.href = `p/${r.id}/` } catch (e) { failed(e) }
  }
  const received = async (name: string, r: Imported) => {
    if (r.pdf) return setStep({ at: 'pdf', path: r.path, name, pages: r.pdf.pages })
    if (r.mains.length > 1 && !r.again) return setStep({ at: 'which', dir: r.path.slice(0, -r.mains[0].length), mains: r.mains })
    await open(r.path, r.again ? undefined : null)
  }
  const upload = async (f: File | undefined) => {
    if (!f) return
    setError(''); setStep({ at: 'busy', text: 'Reading ' + f.name })
    try {
      const r = await fetch('api/upload?name=' + encodeURIComponent(f.name), { method: 'POST', body: f }).catch(() => { throw new Error('Galley could not read this. If it is a folder, zip it first, or use Browse this computer.') }), j = await r.json()
      if (!r.ok) throw new Error(j.error)
      await received(f.name, j)
    } catch (e) { failed(e) }
  }
  /** Something on this computer. LaTeX stays where it is; anything else becomes a paper in Galley's own folder. */
  const choose = async (path: string) => {
    setPicking(null); setError(''); setStep({ at: 'busy', text: 'Reading ' + nameOf(path) })
    try {
      if (/\.(tex|zip|tar|tgz|tar\.gz)$/i.test(path)) setStep({ at: 'setup', path, ...(await api<{ context: string | null }>('GET', '/suggest?path=' + encodeURIComponent(path))) })
      else await received(nameOf(path), await api<Imported>('POST', '/import', { path }))
    } catch (e) { failed(e) }
  }
  const rebuild = async (s: Extract<Step, { at: 'pdf' }>, pick: Pick | null) => {
    try { const job = await api<Job>('POST', '/rebuild', { path: s.path, pick }); remember('job', { id: job.id, name: s.name }); setStep({ at: 'job', id: job.id, name: s.name, job }) } catch (e) { failed(e) }
  }

  // ---------- a PDF being rebuilt ----------
  const id = step.at === 'job' ? step.id : ''
  useEffect(() => {
    if (!id) return
    let gone = false, timer = 0
    const look = async () => {
      try {
        const job = await api<Job>('GET', '/rebuild/' + id); if (gone) return
        if (job.state === 'running') { setStep(s => (s.at === 'job' ? { ...s, job } : s)); timer = window.setTimeout(look, 700); return }
        remember('job', null)
        if (job.state === 'done') void open(job.path, null); else if (job.state === 'stopped') start(); else failed(new Error(job.note || 'This PDF could not be rebuilt'))
      } catch (e) { if (!gone) { remember('job', null); failed(e) } }
    }
    void look(); return () => { gone = true; clearTimeout(timer) }
  }, [id])

  const dropping = step.at === 'start' || step.at === 'setup' || step.at === 'which' || step.at === 'pdf'
  return (
    <div className={'home' + (over ? ' over' : '')} onDragOver={e => { e.preventDefault(); setOver(dropping) }} onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }} onDrop={e => { e.preventDefault(); setOver(false); if (dropping) void upload(e.dataTransfer.files[0]) }}>
      <main>
        <div className="brand"><svg viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="1" width="12" height="14" rx="2.5" /><path d="M5 5h6M5 8h6M5 11h3" /></svg>Galley</div>
        <h1>Open a paper</h1>
        <section className={'drop' + (step.at === 'start' ? ' empty2' : '')} aria-live="polite">
          {step.at === 'start' && <>
            <FileUp className="big" />
            <b>{over ? 'Let go to open it' : 'Drop your paper here'}</b>
            <p>The archive you send to arXiv or Overleaf (.zip or .tar.gz), a .tex file, a PDF, Word or Markdown.</p>
            <div className="acts">
              <label className="btn main">Choose a file<input type="file" accept={ACCEPT} onChange={e => { void upload(e.target.files?.[0]); e.target.value = '' }} /></label>
              <button className="btn line" onClick={() => setPicking('draft')} title="Works on a LaTeX folder where it is, without copying it">Browse this computer</button>
            </div>
          </>}
          {step.at === 'busy' && <p className="doing" role="status"><LoaderCircle className="spin" />{step.text}</p>}
          {step.at === 'which' && <div className="form"><h2>Which one is the paper?</h2><p>This archive has {step.mains.length} documents.</p>
            <div className="options">{step.mains.map(m => <button key={m} onClick={() => void open(step.dir + m, null)}><FileText />{m}</button>)}</div>
            <div className="acts"><button className="btn" onClick={start}>Cancel</button></div></div>}
          {step.at === 'pdf' && <FromPdf name={step.name} pages={step.pages} onStart={pick => void rebuild(step, pick)} onCancel={start} />}
          {step.at === 'job' && <div className="form"><h2>Rebuilding {step.name}</h2>
            <progress max={step.job?.total || 1} value={step.job ? step.job.done : undefined} aria-label="Progress" />
            <p>{step.job && step.job.total > 1 ? `${step.job.done} of ${step.job.total} parts read. ` : ''}{step.job?.note || 'It opens when it is ready. You can close this page and come back.'}</p>
            <div className="acts"><button className="btn line" onClick={() => void api('DELETE', '/rebuild/' + step.id).catch(() => {})}>Stop</button></div></div>}
          {step.at === 'setup' && <div className="form"><h2>{nameOf(step.path)}</h2><p>{short(step.path)}</p>
            <div className="field"><FolderOpen /><span><b>{step.context ? short(step.context) : 'No results folder'}</b>{step.context ? 'Models read this folder to check numbers. They cannot change it.' : 'Models see only the paper.'}</span><button className="btn line small" onClick={() => setPicking('context')}>{step.context ? 'Change' : 'Add a results folder'}</button>{step.context && <button className="btn icon" aria-label="Use only the paper" title="Use only the paper" onClick={() => setStep({ ...step, context: null })}><X /></button>}</div>
            <div className="acts"><button className="btn main" onClick={() => void open(step.path, step.context)}>Open paper</button><button className="btn" onClick={start}>Cancel</button></div></div>}
        </section>
        {error && <p className="wrong" role="alert">{error}</p>}

        {papers && papers.length > 0 && <><h2>Your papers</h2><ul className="papers">{papers.map(p => <li key={p.id}>
          <a href={p.there ? `p/${p.id}/` : undefined}><FileText /><span className="body"><b>{p.name}</b><small title={p.path}>{p.there ? short(p.path) : `Not found: ${short(p.path)}`}</small></span>
            {p.waiting > 0 && <span className="tag" title={`${p.waiting} waiting for internet`}><CloudOff />{p.waiting}</span>}
            {p.open > 0 && <span className="tag" title={`${p.open} open ${p.open === 1 ? 'comment' : 'comments'}`}><MessageSquare />{p.open}</span>}
            <span className="when">{ago(p.at)}</span></a>
          {p.there && <button className="btn icon" aria-label={`Results folder of ${p.name}`} title={'Results folder: ' + short(p.context)} onClick={() => { setError(''); setStep({ at: 'setup', path: p.path, context: p.context }); scrollTo(0, 0) }}><FolderOpen /></button>}
          <button className="btn icon" aria-label={`Remove ${p.name} from this list`} title="Remove from this list. The files stay." onClick={() => void api<Listed[]>('DELETE', '/papers/' + p.id).then(setPapers).catch(failed)}><X /></button>
        </li>)}</ul></>}
      </main>
      {picking && <Browser kind={picking} from={step.at === 'setup' ? step.context ?? step.path : undefined} onClose={() => setPicking(null)} onPick={path => { if (picking === 'draft') void choose(path); else { setPicking(null); setStep(s => (s.at === 'setup' ? { ...s, context: path } : s)) } }} />}
    </div>
  )
}

/** A PDF has lost its LaTeX. A model can write equations and tables again; without one they stay as images. */
function FromPdf({ name, pages, onStart, onCancel }: { name: string; pages: number; onStart: (p: Pick | null) => void; onCancel: () => void }) {
  const [now, setNow] = useState<{ models: Model[]; up: string[] } | null>(null), [picks, setPicks] = useState<Pick[]>([]), [how, setHow] = useState<'model' | 'plain' | null>(null), [busy, setBusy] = useState(false)
  useEffect(() => { void api<{ models: Model[]; up: string[] }>('GET', '/online').then(r => {
    const can = r.models.filter(m => r.up.includes(m.provider)), known = remembered<Pick[]>('picks', []).find(p => can.some(m => m.id === p.model)), id = known?.model ?? (can.find(m => /neon/i.test(m.label)) ?? can[0])?.id
    setNow({ models: can, up: r.up }); if (id) setPicks([{ model: id, effort: 'low' }])
  }).catch(() => setNow({ models: [], up: [] })) }, [])
  const can = !!now?.models.length, chosen = how ?? (now && !can ? 'plain' : 'model')
  const option = (k: 'model' | 'plain', title: string, text: ReactNode, off = false) => <label className={'option' + (off ? ' off' : '')}><input type="radio" name="how" checked={chosen === k} disabled={off} onChange={() => setHow(k)} /><span><b>{title}</b>{text}</span></label>
  return (
    <form className="form" onSubmit={e => { e.preventDefault(); setBusy(true); onStart(chosen === 'model' ? picks[0] : null) }}>
      <h2>{name}</h2><p>{pages} {pages === 1 ? 'page' : 'pages'}. A PDF has no LaTeX inside, so Galley writes it again. If you have the source, open that instead.</p>
      {option('model', 'With a model', now && !can ? 'No model can be reached now. This needs internet.' : 'Equations and tables become LaTeX you can edit. Compared with the PDF afterwards, but small wording changes are possible. Takes minutes and uses your plan.', !!now && !can)}
      {option('plain', 'Without a model', 'Ready in seconds, also offline. Equations and tables stay as images.')}
      <div className="acts"><button className="btn main" disabled={busy || !now || (chosen === 'model' && !picks.length)}>{now ? 'Rebuild and open' : 'Checking for internet'}</button>{can && chosen === 'model' && <ModelPicker models={now.models} picks={picks} setPicks={setPicks} max={1} />}<span className="gap" /><button type="button" className="btn" onClick={onCancel}>Cancel</button></div>
    </form>
  )
}

/** Browses this computer's folders. A web page cannot learn a file's real location from the system's own dialog. */
function Browser({ kind, from, onPick, onClose }: { kind: 'draft' | 'context'; from?: string; onPick: (path: string) => void; onClose: () => void }) {
  const [at, setAt] = useState<Folder | null>(null), [error, setError] = useState(''), dialog = useRef<HTMLDialogElement>(null)
  const go = (path: string) => { void api<Folder>('GET', '/browse?path=' + encodeURIComponent(path)).then(f => { setAt(f); setError(''); remember('folder', f.path) }).catch(e => setError(e.message)) }
  useEffect(() => { dialog.current?.showModal(); go(from ?? remembered('folder', '')) }, [])
  return (
    <dialog className="browser" aria-label={kind === 'draft' ? 'Choose a paper' : 'Choose the results folder'} ref={dialog} onClose={onClose}>
      <form onSubmit={e => { e.preventDefault(); go(String(new FormData(e.currentTarget).get('path'))) }}><input key={at?.path} name="path" defaultValue={at?.path} aria-label="Folder" spellCheck={false} autoComplete="off" /></form>
      {error && <p className="wrong" role="alert">{error}</p>}
      <div className="entries">
        {at?.parent && <button onClick={() => go(at.parent!)}><ArrowUp />Up one folder</button>}
        {kind === 'draft' && at?.drafts.map(n => <button key={n} className="pickable" onClick={() => onPick(join(at.path, n))}>{/\.(zip|tar|gz|tgz)$/i.test(n) ? <FileArchive /> : <FileText />}{n}</button>)}
        {at?.folders.map(n => <button key={n} onClick={() => go(join(at.path, n))}><FolderIcon />{n}</button>)}
        {at && !at.folders.length && !at.drafts.length && <p className="empty">Nothing here.</p>}
      </div>
      <div className="choose"><span className="dim">{kind === 'draft' ? 'Papers in this folder are in bold.' : 'Go into the folder, then press Use this folder.'}</span><span className="gap" /><button className="btn" onClick={onClose}>Cancel</button>{kind === 'context' && <button className="btn main" disabled={!at} onClick={() => onPick(at!.path)}>Use this folder</button>}</div>
    </dialog>
  )
}
