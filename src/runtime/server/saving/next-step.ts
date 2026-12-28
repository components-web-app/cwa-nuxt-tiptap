// Turns what an answer means into the one step a save takes next, and decides what a re-read of the text shows: gone, another owner's, the save's own write landing, known by its row or, for a write of the HTML alone, by a version moved on to that HTML, a write that never landed, a version to adopt, or a write from outside.
import type { Row } from '../text/state-row'
import type { Fresh, Html, Target } from '../owner/core'
import type { Meaning } from './answer'
import { adopts, lastSaved, tookOurWords } from './adopt'

export type Judge = 'conflict' | 'lost' | 'draftGone'

export type Step
  = | { kind: 'landed' }
    | { kind: 'reread', iri: string, judge: Judge }
    | { kind: 'gone' }
    | { kind: 'refuse', status: number }
    | { kind: 'fail', status: number, reason: string }
    | { kind: 'later', status: number }
    | { kind: 'unsaved' }

export type Judged
  = | { is: 'gone' }
    | { is: 'higher', row: Row }
    | { is: 'ours', state: string }
    | { is: 'notLanded' }
    | { is: 'adopt', target: Target }
    | { is: 'outside', fresh: Extract<Fresh, { gone: false }> }

export interface Judging {
  target: Target
  savedHtml: Html
  lineage: string
  term: number
  hash: (html: Html) => string
  sent: (state: string) => { htmlHash: string } | undefined
  uncleaned?: string
  alone?: { html: Html, state: string }
}

export function stepOf(meaning: Meaning, { iri, published }: { iri: string, published: string }): Step {
  switch (meaning.is) {
    case 'saved':
      return { kind: 'landed' }
    case 'drafted':
      return { kind: 'reread', iri: published, judge: 'conflict' }
    case 'conflict':
      return { kind: 'reread', iri, judge: 'conflict' }
    case 'lost':
      return { kind: 'reread', iri, judge: 'lost' }
    case 'draftGone':
      return { kind: 'reread', iri: published, judge: 'draftGone' }
    case 'gone':
      return { kind: 'gone' }
    case 'refused':
      return { kind: 'refuse', status: meaning.status }
    case 'invalid':
      return { kind: 'fail', status: meaning.status, reason: meaning.reason }
    case 'trouble':
      return { kind: 'later', status: meaning.status }
    case 'misdirected':
      return { kind: 'unsaved' }
  }
}

export function judge(kind: Judge, fresh: Fresh, { target, savedHtml, lineage, term, hash, sent, uncleaned, alone }: Judging): Judged {
  if (fresh.gone) {
    return { is: 'gone' }
  }
  const { row } = fresh
  if (row && row.term > term) {
    return { is: 'higher', row }
  }
  const ours = row && row.term === term ? sent(row.state) : undefined
  if (row && ours && row.htmlHash === ours.htmlHash && row.forVersion === fresh.version) {
    return { is: 'ours', state: row.state }
  }
  if (alone && fresh.html === alone.html && (fresh.iri !== target.iri || fresh.version !== target.version)) {
    return { is: 'ours', state: alone.state }
  }
  if (kind === 'lost' && fresh.iri === target.iri && fresh.version === target.version && row?.version === target.row?.version) {
    return { is: 'notLanded' }
  }
  const room = { savedHtml: lastSaved(savedHtml, target), lineage }
  const ourUncleaned = !!row && row.state === uncleaned && row.lineage === lineage && fresh.html === room.savedHtml
  if (kind === 'draftGone' && !fresh.draft ? tookOurWords(fresh, room) : adopts(fresh, room, hash) || ourUncleaned) {
    return { is: 'adopt', target: { iri: fresh.iri, draft: fresh.draft, publishable: target.publishable, version: fresh.version, html: fresh.html, row, unread: fresh.unread } }
  }
  return { is: 'outside', fresh }
}
