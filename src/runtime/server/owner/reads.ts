// Reads and writes what the API stores for a text's owner: a component as published or as its draft, its state row or, when that can't be used, where it is, both together, the row written for a version, read back when its answer never came and sent again over the same version until the row or an answer says it landed, so it never lands after it was given up, the text a version leads to now, and a read of the room's target that no save or op moved on meanwhile.
import type { Answer, OwnerRequest } from '../linking/relay-write'
import type { StateBlob, TextBlobs } from '../text/state-blob'
import { readRow, readUnread } from '../text/state-row'
import type { Row } from '../text/state-row'
import type { Fresh, Html, Target, TextRoom } from './core'

export class ReadFailed extends Error {
  constructor(readonly iri: string, readonly status: number) {
    super(`Reading ${iri} answered ${status}`)
  }
}

const ok = (answer: Answer) => answer.status >= 200 && answer.status < 300
const WRITE_TRIES = 3

export function createReads({ field, live, blobs, request }: { field: string, live: string, blobs: TextBlobs, request: (build: OwnerRequest, iri: string) => Promise<Answer> }) {
  async function storedRow(iri: string) {
    const answer = await request({ kind: 'rows', iri, background: true }, iri)
    if (!ok(answer)) {
      throw new ReadFailed(iri, answer.status)
    }
    return (((answer.body ?? {}) as { member?: unknown[] }).member ?? [])[0]
  }

  async function rowOf(iri: string) {
    return readRow(await storedRow(iri), blobs)
  }

  return {
    rowOf,
    async fresh(iri: string): Promise<Fresh> {
      const [answer, stored] = await Promise.all([request({ kind: 'read', iri, ...(iri === live && { published: true }), background: true }, iri), storedRow(iri)])
      const row = readRow(stored, blobs)
      if (answer.status === 404) {
        return { gone: true }
      }
      if (!ok(answer)) {
        throw new ReadFailed(iri, answer.status)
      }
      const item = (answer.body ?? {}) as Record<string, any>
      return { gone: false, iri, draft: iri !== live, version: Number(item._metadata?.version), html: (item[field] ?? null) as Html, row, unread: row ? undefined : readUnread(stored), item }
    },
    async writeRow(target: Pick<Target, 'iri' | 'version' | 'unread'> & { row: Pick<Row, 'iri' | 'version'> | undefined }, blob: StateBlob, htmlHash: string): Promise<Row | undefined> {
      const body = { state: blobs.encode(blob, htmlHash), htmlHash, forVersion: target.version }
      const row = target.row ?? target.unread
      const landed = () => rowOf(target.iri).then(held => held?.state === body.state ? held : undefined, () => undefined)
      for (let tries = 0; tries < WRITE_TRIES; tries++) {
        const answer = row
          ? await request({ kind: 'writeRow', iri: target.iri, row: row.iri, ifMatch: `"${row.version}"`, background: true, body }, target.iri)
          : await request({ kind: 'createRow', iri: target.iri, background: true, body }, target.iri)
        if (ok(answer)) {
          return readRow(answer.body, blobs)
        }
        const unanswered = answer.status === 0
        const held = unanswered || (tries > 0 && answer.status === 412) ? await landed() : undefined
        if (held || !unanswered || !row) {
          return held
        }
      }
      return undefined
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
