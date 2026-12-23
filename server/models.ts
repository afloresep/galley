import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { connect } from 'node:tls'
import type { Model } from '../shared/types.ts'
import { installed, listModels } from './agents.ts'

/** What Galley remembers between papers: the list of papers and the models found last time. */
const config = join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'galley')
export const readJson = <T>(path: string, fallback: T): T => { try { return JSON.parse(readFileSync(path, 'utf8')) } catch { return fallback } }
export const writeJson = (path: string, data: unknown) => { writeFileSync(path + '.tmp', JSON.stringify(data, null, 1)); renameSync(path + '.tmp', path) }
export const recall = <T>(name: string, fallback: T) => readJson<T>(join(config, name), fallback)
export const keep = (name: string, data: unknown) => { mkdirSync(config, { recursive: true }); writeJson(join(config, name), data) }

// The apps may need the internet to list their models, so start from the last list.
export let models: Model[] = recall<Model[]>('models.json', []).filter(m => installed(m.provider))
const waiting = new Set<(m: Model[]) => void>()
export const onModels = (f: (m: Model[]) => void) => { waiting.add(f) }
export const modelsReady = listModels().then(found => {
  const order = ['gemini', 'codex', 'claude'], missing = models.filter(m => !found.some(f => f.provider === m.provider))
  models = [...found, ...missing].sort((a, b) => order.indexOf(a.provider) - order.indexOf(b.provider))
  keep('models.json', models); for (const f of waiting) f(models)
}).catch(e => console.error('Could not list models:', e.message))

// ---------- the internet ----------

const HOST: Record<string, string> = { claude: 'api.anthropic.com', codex: 'chatgpt.com', gemini: 'www.googleapis.com' }
/** Whether a provider can be reached. The certificate must be valid, so the sign-in page of a plane or hotel does not count. */
export function online(provider: string): Promise<boolean> {
  if (process.env.HTTPS_PROXY || process.env.https_proxy) return Promise.resolve(true)
  return new Promise(done => {
    const s = connect({ host: HOST[provider], port: 443, servername: HOST[provider] })
    const end = (ok: boolean) => { clearTimeout(timer); s.destroy(); done(ok) }
    const timer = setTimeout(() => end(false), 6000)
    s.once('secureConnect', () => end(true)).once('error', () => end(false))
  })
}

// ---------- taking turns ----------

const AT_ONCE = 3
type Job = { key: string; provider: string; go: () => Promise<void> }
const line: Job[] = [], active: Record<string, number> = {}
export function queue(job?: Job) {
  if (job) line.push(job)
  for (let i = 0; i < line.length; i++) {
    const j = line[i]
    if ((active[j.provider] ?? 0) >= AT_ONCE) continue
    line.splice(i--, 1); active[j.provider] = (active[j.provider] ?? 0) + 1
    void j.go().catch(e => console.error(e)).finally(() => { active[j.provider]--; queue() })
  }
}
export const unqueue = (key: string) => { const i = line.findIndex(j => j.key === key); if (i >= 0) line.splice(i, 1) }
