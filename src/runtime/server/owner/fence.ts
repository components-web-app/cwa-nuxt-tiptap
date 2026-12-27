// Fences a text's row for a new term: a write of the term and this server, and a new generation when given one, with If-Match on the row just read and no forVersion, read again and tried again while the row's term is lower, and given up once a higher term holds it.
import type { TextBlobs } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Answer, OwnerRequest } from '../linking/relay-write'

const TRIES = 5

export type Fenced = { row: Row } | { higher: Row } | { failed: number }

export async function fenceRow({ iri, row, term, server, gen, blobs, send, reread }: { iri: string, row: Row, term: number, server: string, gen?: number, blobs: TextBlobs, send: (request: OwnerRequest) => Promise<Answer>, reread: () => Promise<Row | undefined> }): Promise<Fenced> {
  let held: Row | undefined = row
  const sent = new Set<string>()
  for (let tries = 0; held && tries < TRIES; tries++) {
    if (held.term === term && sent.has(held.state)) {
      return { row: held }
    }
    if (held.term >= term) {
      return { higher: held }
    }
    const state = blobs.encode({ y: held.y, gen: gen ?? held.gen, lineage: held.lineage, term, server, ops: held.ops, authors: held.authors }, held.htmlHash)
    sent.add(state)
    const answer = await send({ kind: 'writeRow', iri, row: held.iri, ifMatch: `"${held.version}"`, background: true, body: { state, htmlHash: held.htmlHash } })
    const written = answer.status < 300 && answer.status >= 200 ? readRow(answer.body, blobs) : undefined
    if (written) {
      return { row: written }
    }
    if (answer.status !== 412 && answer.status !== 0) {
      return { failed: answer.status }
    }
    held = await reread()
  }
  return { failed: 0 }
}
