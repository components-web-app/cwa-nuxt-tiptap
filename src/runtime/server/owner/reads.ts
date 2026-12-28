// Reads and writes what the API stores for a text's owner: a component as published or as its draft, its state row or, when that can't be used, where it is, both together, a version not found being gone whether or not its row could be read, the row written for a version through the API writes, read back with its version, and refused only when the API stored nothing, the text a version leads to now, and a read of the room's target that no save or op moved on meanwhile.
import type { Answer, OwnerRequest } from '../linking/relay-write'
import type { ApiWrites, Written } from '../saving/api-writes'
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

type RowTarget = Pick<Target, 'iri' | 'version' | 'unread'> & { row: Pick<Row, 'iri' | 'version'> | undefined }

export function createReads({ field, live, blobs, request, write }: { field: string, live: string, blobs: TextBlobs, request: (build: OwnerRequest, iri: string) => Promise<Answer>, write: ApiWrites['write'] }) {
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

  async function fresh(iri: string): Promise<Fresh> {
    const [answer, stored] = await Promise.all([request({ kind: 'read', iri, ...(iri === live && { published: true }), background: true }, iri), storedRow(iri).catch((error: unknown) => error)])
    if (answer.status === 404) {
      return { gone: true }
    }
    if (!ok(answer)) {
      throw new ReadFailed(iri, answer.status)
    }
    if (stored instanceof Error) {
      throw stored
    }
    const row = readRow(stored, blobs)
    const item = (answer.body ?? {}) as Record<string, any>
    return { gone: false, iri, draft: iri !== live, version: Number(item._metadata?.version), html: (item[field] ?? null) as Html, row, unread: row ? undefined : readUnread(stored), item }
  }

  function sendRow(target: RowTarget, blob: StateBlob, htmlHash: string): Promise<Written> {
    const body = { state: blobs.encode(blob, htmlHash), htmlHash, forVersion: target.version }
    const row = target.row ?? target.unread
    const build: OwnerRequest = row
      ? { kind: 'writeRow', iri: target.iri, row: row.iri, ifMatch: `"${row.version}"`, background: true, body }
      : { kind: 'createRow', iri: target.iri, background: true, body }
    return write({ request: build, state: body.state, resend: !!row, readBack: () => fresh(target.iri) }, 'any')
  }

  function writtenRow(written: Written): Row | undefined {
    if (written.is !== 'landed') {
      return undefined
    }
    return written.fresh ? (written.fresh.gone ? undefined : written.fresh.row) : readRow(written.body, blobs)
  }

  return {
    rowOf,
    fresh,
    sendRow,
    writtenRow,
    async writeRow(target: RowTarget, blob: StateBlob, htmlHash: string): Promise<Row | 'refused' | 'unknown'> {
      const written = await sendRow(target, blob, htmlHash)
      return writtenRow(written) ?? (written.is === 'answered' || written.is === 'unsent' ? 'refused' : 'unknown')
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
