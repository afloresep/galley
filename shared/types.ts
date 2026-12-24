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
  /** Files it opened, and what it searched or opened on the web. */
  read: string[]
  seconds: number
  /** For an answer in a chat: the comment each suggestion became, by its position. */
  made?: Record<number, string>
}
/** `by`: the collaborator who wrote it, when it was not the author. */
export type Round = { id: string; at: number; ask: string; by?: string; replies: Reply[] }
/** A model's own conversation about a thread: the last question it answered and how the paper was then. */
export type Session = { id: string; round: string; files: Record<string, string> }
export type Status = 'draft' | 'open' | 'later' | 'accepted' | 'rejected'
export type Thread = {
  id: string
  /** A chat about the whole paper: no passage, and each suggestion can become a comment of its own. */
  whole?: boolean
  /** The chat it came from. */
  chat?: string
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
  /** By model. */
  sessions?: Record<string, Session>
  updated: number
}
export type Anchor = { id: string; from: number; to: number; quote: string }
export type Cite = { author: string; year: string; title: string }
export type Context = { macros: Record<string, string>; cites: Record<string, Cite>; refs: Record<string, string>; /** Images by path, in a review copy. */ figures?: Record<string, string>; /** Section counters where this file begins, when it is one part of a paper. */ start?: { counts: number[]; appendix: boolean } }
export type Heading = { file: string; from: number; level: number; number: string; html: string }
export type Project = { name: string; dir: string; context: string; main: string; files: string[] }
export type State = { project: Project; threads: Thread[]; rules: string[]; models: Model[]; ctx: Context; outline: Heading[]; /** Something to know about how this paper was made, until it is dismissed. */ notice: string }
export type Version = { rev: string; at: number; label: string }
export type Build = { ok: boolean; at: number; errors: { file: string; line: number; text: string }[]; pdf: boolean }
export type Pick = { model: string; effort: string }
export type Listed = { id: string; name: string; path: string; context: string; at: number; there: boolean; waiting: number; open: number }
/** A file handed in on the start page. A PDF still has to be rebuilt; `mains` are the papers found in an archive. */
export type Imported = { path: string; mains: string[]; pdf?: { pages: number; title: string }; again: boolean }
export type Job = { id: string; state: 'running' | 'done' | 'error' | 'stopped'; done: number; total: number; note: string; path: string }
/** The paper inside a review copy: all its files as one text, and where each piece came from. */
export type Review = { id: string; name: string; at: number; text: string; parts: { at: number; file: string; from: number; length: number }[]; ctx: Context }
/** The file a collaborator sends back. */
export type Comments = { galley: 'comments'; paper: string; by: string; comments: { id: string; file: string; from: number; to: number; quote: string; text: string; at: number }[] }
