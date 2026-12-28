// The adopt rules: a version someone else made or wrote is taken as the target only when it holds our last saved HTML and any row it has is our lineage's, written for what it stores; a row on our lineage, written for the version read and its HTML, that holds only what the room holds and something its last save doesn't is the room's own saved past, moved to when it is newer than the target; a live version holding our last saved HTML after our draft went means a publish took our words; and our last saved HTML counts only while the target still stores it.
import * as Y from 'yjs'
import type { Fresh, Html, Saved, Target } from '../owner/core'
import { staleRow } from '../owner/stale-row'
import { forkOf } from '../text/fork'
import { holdsAll } from '../text/holds'

type Read = Extract<Fresh, { gone: false }>

export interface Ours { savedHtml: Html | undefined, lineage: string }

export interface Past { target: Target, saved: Saved, moved: boolean }

export function adopts(fresh: Read, { savedHtml, lineage }: Ours, hash: (html: Html) => string) {
  return fresh.html === savedHtml && (!fresh.row || (fresh.row.lineage === lineage && !staleRow(fresh.row, fresh, hash)))
}

export function pastOfRoom(fresh: Read, { doc, lineage, target, saved: last }: { doc: Y.Doc, lineage: string, target: Target, saved: Saved }, hash: (html: Html) => string): Past | undefined {
  const { row, version, html } = fresh
  if (!row || row.lineage !== lineage || row.forVersion !== version || row.htmlHash !== hash(html) || !holdsAll(doc, row.y) || Y.snapshotContainsUpdate(last.snapshot, row.y)) {
    return undefined
  }
  const copy = forkOf(row.y)
  const saved = { y: row.y, snapshot: Y.snapshot(copy), html }
  copy.destroy()
  return { target: { iri: fresh.iri, draft: fresh.draft, publishable: target.publishable, version, html, row, unread: fresh.unread }, saved, moved: fresh.iri !== target.iri || version > target.version }
}

export function tookOurWords(fresh: Read, { savedHtml }: Ours) {
  return !fresh.draft && fresh.html === savedHtml
}

export function lastSaved(savedHtml: Html, target: Pick<Target, 'html'>) {
  return savedHtml === target.html ? savedHtml : undefined
}
