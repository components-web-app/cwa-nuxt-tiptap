// Fences a text's row for a new term: a write of the term and this server, and a new generation when given one, with If-Match on the row just read and no forVersion, read again and tried again while the row's term is lower, and given up once a higher term holds it or the write's outcome stays unknown.
import type { TextBlobs } from '../text/state-blob'
import type { Row } from '../text/state-row'
import { MISDIRECTED } from '../linking/relay-write'
import { writtenRow } from '../saving/api-writes'
import type { WriteOf, Written } from '../saving/api-writes'
import type { Fresh } from './core'

const TRIES = 5

export type Fenced = { row: Row } | { higher: Row } | { failed: number }

export async function fenceRow({ iri, row, term, server, gen, blobs, write, readBack, reread }: { iri: string, row: Row, term: number, server: string, gen?: number, blobs: TextBlobs, write: (write: WriteOf) => Promise<Written>, readBack: () => Promise<Fresh>, reread: () => Promise<Row | undefined> }): Promise<Fenced> {
  let held: Row | undefined = row
  for (let tries = 0; held && tries < TRIES; tries++) {
    if (held.term >= term) {
      return { higher: held }
    }
    const state = blobs.encode({ y: held.y, gen: gen ?? held.gen, lineage: held.lineage, term, server, ops: held.ops, deletes: held.deletes, ran: held.ran }, held.htmlHash)
    const written = await write({ request: { kind: 'writeRow', iri, row: held.iri, ifMatch: `"${held.version}"`, background: true, body: { state, htmlHash: held.htmlHash } }, state, htmlHash: held.htmlHash, resend: false, readBack })
    if (written.is === 'landed') {
      const landed = writtenRow(written, blobs)
      return landed ? { row: landed } : { failed: 0 }
    }
    if (written.is !== 'answered' || written.answer.status !== 412) {
      return { failed: written.is === 'answered' ? written.answer.status : written.is === 'unsent' ? MISDIRECTED : 0 }
    }
    held = await reread()
  }
  return { failed: 0 }
}
