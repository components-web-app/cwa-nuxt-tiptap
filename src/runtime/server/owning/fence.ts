// Fences a version's row for a new term: a term-only write with If-Match on the row just read and no forVersion, read again and tried again while the row's term is lower, and given up once a higher term holds it.
import { encodeStateBlob } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Answer, OwnerRequest } from '../linking/relay-write'

const TRIES = 5

export type Fenced = { row: Row } | { higher: Row } | { failed: number }

export async function fenceRow({ iri, row, term, send, reread }: { iri: string, row: Row, term: number, send: (request: OwnerRequest) => Promise<Answer>, reread: () => Promise<Row | undefined> }): Promise<Fenced> {
  let held: Row | undefined = row
  for (let tries = 0; held && tries < TRIES; tries++) {
    if (held.term > term) {
      return { higher: held }
    }
    if (held.term === term) {
      return { row: held }
    }
    const answer = await send({ kind: 'writeRow', iri, row: held.iri, ifMatch: `"${held.version}"`, background: true, body: { state: encodeStateBlob({ y: held.y, epoch: held.epoch, term }), htmlHash: held.htmlHash } })
    const written = answer.status < 300 && answer.status >= 200 ? readRow(answer.body) : undefined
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
