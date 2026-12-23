/** Addresses are relative: the start page is at /, each paper at /p/<id>/. */
export class ApiError extends Error { status: number; body: any; constructor(status: number, body: any) { super(body?.error ?? 'Galley is not answering'); this.status = status; this.body = body } }

export async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  let r: Response
  try { r = await fetch('api' + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined }) }
  catch { throw new ApiError(0, { error: 'Galley is not running. Start it again in the terminal.' }) }
  const data = await r.json().catch(() => null)
  if (!r.ok) throw new ApiError(r.status, data)
  return data
}

export function remembered<T>(key: string, fallback: T): T { try { return JSON.parse(localStorage.getItem('galley.' + key) ?? '') } catch { return fallback } }
export const remember = (key: string, v: unknown) => { try { localStorage.setItem('galley.' + key, JSON.stringify(v)) } catch { /* private window */ } }
export const CTRL = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'
