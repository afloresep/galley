export type Edit = { old: string; new: string }
export type Model = { id: string; provider: 'claude' | 'codex' | 'gemini'; label: string; plan: string; efforts: string[] }
export type Reply = {
  id: string
  model: string
  label: string
  effort: string
  /** Waiting: written without internet, sent when it is back. */
  state: 'running' | 'waiting' | 'done' | 'error'
  activity: string
  text: string
  edits: Edit[]
  read: string[]
  seconds: number
}
/** `by`: the collaborator who wrote it, when it was not the author. */
export type Round = { id: string; at: number; ask: string; by?: string; replies: Reply[] }
export type Status = 'draft' | 'open' | 'later' | 'accepted' | 'rejected'
export type Thread = {
  id: string
  file: string
  from: number
  to: number
  /** The passage as it reads now. */
  quote: string
  /** The passage as it was when the comment was written. */
  about: string
  status: Status
  rounds: Round[]
  /** Reply shown in the text, and the one accepted once decided. */
  selected: string
  applied: Edit[]
  updated: number
}
export type Anchor = { id: string; from: number; to: number; quote: string }
export type Cite = { author: string; year: string; title: string }
export type Context = { macros: Record<string, string>; cites: Record<string, Cite>; refs: Record<string, string>; /** Images by path, in a review copy. */ figures?: Record<string, string>; /** Section counters where this file begins, when it is one part of a paper. */ start?: { counts: number[]; appendix: boolean } }
export type Heading = { file: string; from: number; level: number; number: string; html: string }
export type Project = { name: string; dir: string; context: string; main: string; files: string[] }
export type State = { project: Project; threads: Thread[]; rules: string[]; models: Model[]; ctx: Context; outline: Heading[] }
export type Version = { rev: string; at: number; label: string }
export type Build = { ok: boolean; at: number; errors: { file: string; line: number; text: string }[]; pdf: boolean }
export type Pick = { model: string; effort: string }
export type Listed = { id: string; name: string; path: string; context: string; at: number; there: boolean; waiting: number }
/** The paper inside a review copy: all its files as one text, and where each piece came from. */
export type Review = { id: string; name: string; at: number; text: string; parts: { at: number; file: string; from: number; length: number }[]; ctx: Context }
/** The file a collaborator sends back. */
export type Comments = { galley: 'comments'; paper: string; by: string; comments: { id: string; file: string; from: number; to: number; quote: string; text: string; at: number }[] }
