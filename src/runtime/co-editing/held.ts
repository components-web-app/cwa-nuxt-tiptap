// Reads why a shared text is held read-only while a window's Publish, Delete or Add runs, if it is, and when that hold ends.
import type * as Y from 'yjs'

export const HOLD = 'cwa:hold'
export const HOLD_REASONS = ['publishing', 'deleting', 'adding'] as const

export type HoldReason = typeof HOLD_REASONS[number]
export interface Hold { reason: HoldReason, until: number, flushed?: true }

export function holdsOf(doc: Y.Doc) {
  return doc.getMap<Hold>(HOLD)
}

export function heldFor(doc: Y.Doc, now = Date.now()): HoldReason | undefined {
  return [...holdsOf(doc).values()].filter(({ until }) => until > now).sort((a, b) => b.until - a.until)[0]?.reason
}

export function holdEnds(doc: Y.Doc, now = Date.now()) {
  return Math.min(...[...holdsOf(doc).values()].map(({ until }) => until).filter(until => until > now))
}
