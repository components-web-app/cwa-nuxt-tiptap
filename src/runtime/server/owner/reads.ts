// Reads and writes what the API stores for a text's owner: a component as published or as its draft, its state row, both together, the row written for a version, the text a version leads to now, and a read of the room's target that no save or op moved on meanwhile.
import type { Answer, OwnerRequest } from '../linking/relay-write'
import { encodeStateBlob } from '../text/state-blob'
import type { StateBlob } from '../text/state-blob'
import { readRow } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Fresh, Html, Target, TextRoom } from './core'

export class ReadFailed extends Error {
  constructor(readonly iri: string, readonly status: number) {
    super(`Reading ${iri} answered ${status}`)
  }
}

const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300

export function createReads({ field, live, request }: { field: string, live: string, request: (build: OwnerRequest, iri: string) => Promise<Answer> }) {
  async function rowOf(iri: string) {
    const answer = await request({ kind: 'rows', iri, background: true }, iri)
    if (!ok(answer)) {
      throw new ReadFailed(iri, answer.status)
    }
    return readRow((((answer.body ?? {}) as { member?: unknown[] }).member ?? [])[0])
  }

  return {
    rowOf,
    async fresh(iri: string): Promise<Fresh> {
      const [answer, row] = await Promise.all([request({ kind: 'read', iri, ...(iri === live && { published: true }), background: true }, iri), rowOf(iri)])
      if (answer.status === 404) {
        return { gone: true }
      }
      if (!ok(answer)) {
        throw new ReadFailed(iri, answer.status)
      }
      const item = (answer.body ?? {}) as Record<string, any>
      return { gone: false, iri, draft: iri !== live, version: Number(item._metadata?.version), html: (item[field] ?? null) as Html, row, item }
    },
    async writeRow(target: Pick<Target, 'iri' | 'version'> & { row: Pick<Row, 'iri' | 'version'> | undefined }, blob: StateBlob, htmlHash: string): Promise<Row | undefined> {
      const body = { state: encodeStateBlob(blob), htmlHash, forVersion: target.version }
      const answer = target.row
        ? await request({ kind: 'writeRow', iri: target.iri, row: target.row.iri, ifMatch: `"${target.row.version}"`, background: true, body }, target.iri)
        : await request({ kind: 'createRow', iri: target.iri, background: true, body }, target.iri)
      return ok(answer) ? readRow(answer.body) : undefined
    },
  }
}

export type Reads = ReturnType<typeof createReads>

export async function latest(read: (iri: string) => Promise<Fresh>, iri: string, published: string) {
  const first = await read(iri)
  const draftGone = first.gone && iri !== published
  const fresh = draftGone ? await read(published) : first
  const draft = !fresh.gone && !fresh.draft ? (fresh.item as { draftResource?: unknown } | undefined)?.draftResource : undefined
  const drafted = typeof draft === 'string' ? await read(draft) : undefined
  return { fresh: drafted && !drafted.gone ? drafted : fresh, draftGone }
}

export async function settledRead(room: () => TextRoom | undefined, read: (iri: string) => Promise<Fresh>) {
  for (let target = room()?.target; target; target = room()?.target) {
    const fresh = await read(target.iri)
    if (room()?.target === target) {
      return fresh
    }
  }
  return undefined
}
