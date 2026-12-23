// Reads what the site's server tells a window of its shared text's records: why the text is held and until when, whether it waits on a question, the question, the draft it holds, the stored version and the windows that typed since the last save.
export const HOLD_REASONS = ['publishing', 'deleting', 'adding'] as const

export type HoldReason = typeof HOLD_REASONS[number]
export interface Question { id: string, theirs: string, asked: number[], answered?: number[] }
export interface RecordsView {
  held?: { reason: HoldReason, until: number }
  waits: boolean
  question?: Question
  draft?: { iri: string, htmls: string[] }
  stored?: string
  typed: number[]
}

const isNumbers = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'number')
const isStrings = (value: unknown) => Array.isArray(value) && value.every(item => typeof item === 'string')

function readable(view: Record<string, any>) {
  const { held, question, draft } = view
  return typeof view.waits === 'boolean' && isNumbers(view.typed)
    && (held === undefined || (HOLD_REASONS.includes(held?.reason) && typeof held.until === 'number'))
    && (question === undefined || (typeof question?.id === 'string' && typeof question.theirs === 'string' && isNumbers(question.asked) && (question.answered === undefined || isNumbers(question.answered))))
    && (draft === undefined || (typeof draft?.iri === 'string' && isStrings(draft.htmls)))
    && (view.stored === undefined || typeof view.stored === 'string')
}

export function readRecords(payload: string): RecordsView | undefined {
  try {
    const view = (JSON.parse(payload) as { records?: unknown }).records
    return view && typeof view === 'object' && readable(view) ? view as RecordsView : undefined
  }
  catch {
    return undefined
  }
}

export function heldFor(view: RecordsView | undefined, now = Date.now()): HoldReason | undefined {
  return view?.held && view.held.until > now ? view.held.reason : undefined
}

export function holdEnds(view: RecordsView | undefined, now = Date.now()) {
  return view?.held && view.held.until > now ? view.held.until : Infinity
}
