#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'

const usage = `galley [draft] [--context <folder>] [--port 4310]

draft      A paper folder, a .tex file or a .zip. A zip is unpacked into a folder beside it.
           Without a draft, Galley opens your list of papers.
--context  Folder the models may read, such as the project with your results.
           Default: the one used last time, or the git repository that contains the paper.
--port     Default: 4310, or the next free port.`

const { values, positionals } = parseArgs({ allowPositionals: true, options: { port: { type: 'string' }, context: { type: 'string' }, help: { type: 'boolean', short: 'h' } } })
if (values.help) { console.log(usage); process.exit(0) }

const free = port => new Promise((done, fail) => {
  const s = createServer().once('error', e => (e.code === 'EADDRINUSE' && !values.port && port < 4400 ? free(port + 1).then(done, fail) : fail(e)))
  s.listen(port, '127.0.0.1', () => s.close(() => done(port)))
})
const show = (port, id) => {
  const url = `http://localhost:${port}/${id ? `p/${id}/` : ''}`
  if (process.platform === 'darwin' && !process.env.SSH_CONNECTION) spawn('open', [url], { stdio: 'ignore', detached: true }).unref()
  return url
}

try {
  const draft = positionals[0] && resolve(positionals[0]), context = values.context && resolve(values.context)
  for (const p of [draft, context]) if (p && !existsSync(p)) throw new Error(`${p} does not exist`)
  const first = Number(values.port ?? 4310)
  const running = await fetch(`http://localhost:${first}/api/home`).then(r => r.json()).then(j => j.galley === true).catch(() => false)
  if (running) {
    let id
    if (draft) {
      const r = await fetch(`http://localhost:${first}/api/open`, { method: 'POST', body: JSON.stringify({ path: draft, context }) }), j = await r.json()
      if (!r.ok) throw new Error(j.error)
      id = j.id
    }
    console.log(`Galley is already running. Open ${show(first, id)}`)
  } else {
    const port = await free(first), { serve, bring } = await import('../server/index.ts')
    await serve(port)
    const paper = draft && await bring(draft, context)
    if (paper) console.log(`Models can read ${paper.context}`)
    console.log(`Open ${show(port, paper?.id)}\nCtrl C stops Galley.`)
  }
} catch (e) {
  console.error(e.code === 'EADDRINUSE' ? `Port ${values.port} is in use. Choose another one.` : e.message)
  process.exit(1)
}
