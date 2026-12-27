// The adopt rule: a version someone else made or wrote is taken as the target only when it holds our last saved HTML and any row it has is our lineage's, written for what it stores; a live version holding our last saved HTML after our draft went means a publish took our words; and our last saved HTML counts only while the target still stores it.
import type { Fresh, Html, Target } from '../owner/core'
import { staleRow } from '../owner/stale-row'

type Read = Extract<Fresh, { gone: false }>

export interface Ours { savedHtml: Html | undefined, lineage: string }

export function adopts(fresh: Read, { savedHtml, lineage }: Ours, hash: (html: Html) => string) {
  return fresh.html === savedHtml && (!fresh.row || (fresh.row.lineage === lineage && !staleRow(fresh.row, fresh, hash)))
}

export function tookOurWords(fresh: Read, { savedHtml }: Ours) {
  return !fresh.draft && fresh.html === savedHtml
}

export function lastSaved(savedHtml: Html, target: Pick<Target, 'html'>) {
  return savedHtml === target.html ? savedHtml : undefined
}
