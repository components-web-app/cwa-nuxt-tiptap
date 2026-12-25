// Tells, from a fresh read of a version's row and component after a 412 or a lost answer, why a save did not land: a higher term, our own write landing late, a draft made from the live version, or a write from outside.
import type { Row } from '../text/state-row'

export interface Sent { y: Uint8Array, snapshot: Uint8Array, html: string | null, htmlHash: string }

export interface Reread { row: Row | undefined, version: number, draft: boolean }

export type Classified
  = | { stop: Row }
    | { ours: Sent, row: Row }
    | { moved: true }
    | { outside: true }
    | { retry: true }

export function classify({ term, sent, reread, held }: { term: number, sent: Map<string, Sent>, reread: Reread, held: { version: number, live: boolean } }): Classified {
  const { row } = reread
  if (row && row.term > term) {
    return { stop: row }
  }
  const ours = row && row.term === term ? sent.get(row.state) : undefined
  if (row && ours && ours.htmlHash === row.htmlHash && row.forVersion === reread.version) {
    return { ours, row }
  }
  if (held.live && reread.draft) {
    return { moved: true }
  }
  if (reread.version > held.version) {
    return { outside: true }
  }
  return { retry: true }
}
