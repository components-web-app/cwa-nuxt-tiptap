// A text's saver on the fake API through the real relay writes and the owner's real requests and API writes: a room on the text, watched for changes outside room entry, its owner's term real and stood down at the n-th call to the API or for whom a save names when a test asks, counting the requests the owner sends after, the owner's side of the saver's deps recorded as calls, and faults a test puts on the API's answers.
import { createPrivateKey } from 'node:crypto'
import * as Y from 'yjs'
import { createTexts } from '../../src/runtime/server/text/text'
import { blobs, encodeBlob } from './signed-blobs'
import { readRow } from '../../src/runtime/server/text/state-row'
import type { Row } from '../../src/runtime/server/text/state-row'
import { createRelayWrites } from '../../src/runtime/server/linking/relay-write'
import type { Answer, HeldConnection, OwnerRequest } from '../../src/runtime/server/linking/relay-write'
import type { ApiRequest, ApiResponse } from '../../src/runtime/server/owner/ports'
import type { Fresh, Html, SaveInput, SaveOptions, Saved, SaverDeps, Target, TextRoom } from '../../src/runtime/server/owner/core'
import type { Holder } from '../../src/runtime/server/saving/proxy'
import type { Change } from '../../src/runtime/server/saving/contributors'
import { createSaver } from '../../src/runtime/server/saving/saver'
import { createRequests } from '../../src/runtime/server/owner/requests'
import { createReads } from '../../src/runtime/server/owner/reads'
import { createRoomEntry } from '../../src/runtime/server/text/room-entry'
import { bodyOf, createFakeCwaApi, userOf } from './fake-cwa-api'
import { BUNDLE_PRIVATE_KEY, readSigned } from './contributors-keys'
import type { FakeApiOptions } from './fake-cwa-api'
import { deferred } from './deferred'
import { createFakeRedis } from './fake-redis'
import { createFakeClock } from './fake-clock'
import { createTerm } from '../../src/runtime/server/owner/term'
import { watchRoom } from './room-watch'

export const P = '/_api/component/html_contents/1'
export const D = `${P}-draft-1`
export const LINEAGE = 'lineage-1'
const API_URL = 'https://api.example.com'
const SITE = 'example.com'
const FIELD = 'html'

export const texts = createTexts([])

export interface Call { method: string, path: string, ifMatch?: string, cookie: string, background: boolean, body?: Record<string, any>, signed?: Record<string, any>, status?: number, answer?: Record<string, any> }

type Then = 'lost' | 'lands-lost' | number | { wait: Promise<void> }

interface Fault { when: (call: Call) => boolean, then: Then, times: number }

export const isWrite = (call: Call) => call.method === 'PATCH' && !call.path.includes('/_/collaboration_states')
export const isRowWrite = (call: Call) => call.method !== 'GET' && call.path.includes('/_/collaboration_states')

export function blobOf(y: Uint8Array, htmlHash: string, term = 1, lineage = LINEAGE) {
  return encodeBlob({ y, gen: 0, lineage, term, server: 'a', ops: 0 }, htmlHash)
}

export function htmlOf(y: Uint8Array) {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, y)
  return texts.toHtml(doc)
}

export async function createSavingWorld({ html = '<p>Start</p>', draft, publishable = true, stores }: { html?: string, draft?: boolean, publishable?: boolean, stores?: FakeApiOptions['stores'] } = {}) {
  const fake = createFakeCwaApi({ iri: P, live: { html, version: 1 }, publishable, stores, draftIri: (published, made) => `${published}-draft-${made}` })
  const { api } = fake
  const y = texts.seed(html)
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, y)
  if (draft) {
    api.draft = { iri: D, html, version: 1 }
    api.draftState = { state: blobOf(y, texts.hash(html)), htmlHash: texts.hash(html), version: 1 }
  }
  else {
    api.state = { state: blobOf(y, texts.hash(html)), htmlHash: texts.hash(html), version: 1 }
  }
  watchRoom(doc, origin => (origin as { source?: string } | null)?.source === 'window')
  const calls: Call[] = []
  const faults: Fault[] = []
  const seen = new Map<string, Set<string>>()

  async function fetch(url: string, request: ApiRequest): Promise<ApiResponse> {
    const path = new URL(url).pathname
    const query = request.query ?? {}
    const search = new URLSearchParams(query).toString()
    const call: Call = { method: request.method, path: search ? `${path}?${search}` : path, ifMatch: request.headers['if-match'], cookie: request.headers.cookie ?? '', background: request.headers['x-cwa-background'] === '1', body: structuredClone(bodyOf(request.body)) as Record<string, any> | undefined, ...(request.headers['x-cwa-contributors'] && { signed: readSigned(request.headers['x-cwa-contributors']).claims }) }
    calls.push(call)
    step()
    const at = faults.findIndex(({ when }) => when(call))
    const then = at >= 0 ? faults[at]!.then : undefined
    if (at >= 0 && --faults[at]!.times <= 0) {
      faults.splice(at, 1)
    }
    if (then === 'lost') {
      call.status = 0
      return { status: 0, headers: {} }
    }
    if (typeof then === 'number') {
      call.status = then
      return { status: then, headers: {}, body: {} }
    }
    if (then && typeof then === 'object') {
      await then.wait
    }
    const response = answer(call, path, request, query)
    if (then === 'lands-lost') {
      call.status = 0
      return { status: 0, headers: {} }
    }
    call.status = response.status
    call.answer = response.body as Record<string, any>
    return response
  }

  function answer(call: Call, path: string, request: ApiRequest, query: Record<string, string>): ApiResponse {
    try {
      const body = fake.handle(call.cookie, path, { method: request.method, headers: request.headers, body: structuredClone(request.body), query })
      const item = body as { '@id'?: string, '_metadata'?: { version?: number } } | undefined
      const version = item?._metadata?.version
      item?.['@id'] && version !== undefined && (seen.get(item['@id']) ?? seen.set(item['@id'], new Set()).get(item['@id'])!).add(`"${version}"`)
      return { status: request.method === 'POST' ? 201 : 200, headers: version === undefined ? {} : { etag: `"${version}"` }, body: structuredClone(body) }
    }
    catch (error) {
      const { statusCode, data } = error as { statusCode?: number, data?: unknown }
      if (!statusCode) {
        throw error
      }
      const item = data as { '@id'?: string, '_metadata'?: { version?: number } } | undefined
      item?.['@id'] && item._metadata?.version !== undefined && (seen.get(item['@id']) ?? seen.set(item['@id'], new Set()).get(item['@id'])!).add(`"${item._metadata.version}"`)
      return { status: statusCode, headers: {}, body: structuredClone(data) }
    }
  }

  const connections = new Map<string, HeldConnection>()
  const connect = (conn: string, cookie = conn): Holder => {
    connections.set(conn, { id: conn, text: `${SITE}:${P}#${FIELD}`, published: P, iri: P, field: FIELD, cookie, user: userOf(cookie), canWrite: true, open: true, leaving: false })
    return { server: 'a', conn }
  }
  const redis = createFakeRedis()
  const term = createTerm({ redis: redis.client('a'), clock: createFakeClock(redis), names: { lease: 'lease', term: 'term' }, server: 'a', lost: () => {} })
  await term.take()
  const sweep = { at: 0, steps: 0, sent: 0, stood: undefined as { sent: number, room: Uint8Array, reports: number, retargets: number } | undefined }
  const step = () => {
    if (++sweep.steps === sweep.at) {
      sweep.stood = { sent: sweep.sent, room: Y.encodeSnapshot(Y.snapshot(doc)), reports: heard.reports.length, retargets: heard.retargets.length }
      term.standDown()
    }
  }
  const world = {
    get acting() {
      return term.acting()
    },
    set acting(on: boolean) {
      on || term.standDown()
    },
    term: 1,
    ops: 0,
    contributors: [] as string[],
    naming: Promise.resolve() as Promise<unknown>,
  }
  const relay = createRelayWrites({ apiUrl: API_URL, fetch, contributorsKey: createPrivateKey(BUNDLE_PRIVATE_KEY), connection: id => connections.get(id), highestTerm: () => true })
  const readers = () => [...connections.values()].filter(({ open }) => open).map(({ id }): Holder => ({ server: 'a', conn: id }))
  const proxy = { send: (holder: Holder, build: OwnerRequest, at: number): Promise<Answer> => {
    sweep.sent++
    return relay.run(holder.conn, build, at)
  } }
  const owner = { get term() {
    return world.term
  }, check: term.check, answer: term.answer, act: term.act }
  const requests = createRequests({ server: 'a', proxy, people: { readers, heardFrom: () => {}, unheard: () => {} }, closed: () => {}, outranked: () => {}, term: owner, same: texts.same })
  const { writes } = requests
  const request = (build: Parameters<SaverDeps['request']>[0], _iri: string, holder: Holder): Promise<Answer> => requests.as(build, holder)

  async function fresh(iri: string, holder: Holder): Promise<Fresh> {
    const read = await request({ kind: 'read', iri, ...(iri === P && { published: true }), background: true }, iri, holder)
    if (read.status === 404) {
      return { gone: true }
    }
    if (read.status !== 200) {
      throw Object.assign(new Error(`The read of ${iri} answered ${read.status}`), { iri, status: read.status })
    }
    const item = read.body as Record<string, any>
    const rows = await request({ kind: 'rows', iri: item['@id'], background: true }, item['@id'], holder)
    if (rows.status !== 200) {
      throw Object.assign(new Error(`The rows of ${iri} answered ${rows.status}`), { iri, status: rows.status })
    }
    return { gone: false, iri: item['@id'], draft: item['@id'] !== P, version: item._metadata.version, html: (item[FIELD] ?? null) as Html, row: readRow(((rows.body as { member: unknown[] }).member ?? [])[0], blobs), item }
  }

  const stored = (iri: string) => fake.handle('admin', iri, {}) as Record<string, any>
  const rowOf = (iri: string): Row | undefined => readRow((fake.handle('admin', '/_/collaboration_states', { query: { component: iri, field: FIELD } }) as { member: unknown[] }).member[0], blobs)
  const targetOf = (iri: string): Target => {
    const item = stored(iri)
    return { iri: item['@id'], draft: typeof item.publishedResource === 'string', publishable, version: item._metadata.version, html: item[FIELD] ?? null, row: rowOf(item['@id']) }
  }
  const savedOf = (state: Uint8Array, html: Html): Saved => {
    const at = new Y.Doc({ gc: false })
    Y.applyUpdate(at, state)
    return { y: state, snapshot: Y.snapshot(at), html }
  }

  const room: TextRoom = { text: { site: SITE, iri: P, field: FIELD }, name: `${SITE}/${P}#${FIELD}@0`, gen: 0, lineage: LINEAGE, doc, target: targetOf(draft ? D : P), saved: savedOf(y, html) }

  const heard = {
    outside: [] as Extract<Fresh, { gone: false }>[],
    gone: 0,
    refused: [] as Holder[],
    higher: [] as Row[],
    later: [] as Holder[],
    reports: [] as unknown[][],
    retargets: [] as { target: Target, saved?: Saved }[],
    logs: [] as { event: string, fields: Record<string, unknown> }[],
    credits: [] as Change[],
    named: [] as { base: Y.Snapshot, now: Y.Snapshot, wait: boolean }[],
  }

  const reads = createReads({ field: FIELD, live: P, blobs, request: (build, iri) => request(build, iri, readers()[0]!), write: writes.write })

  const origin = { source: 'server' }
  const entry = createRoomEntry({ term, origin })
  const deps: SaverDeps = {
    text: room.text,
    server: 'a',
    texts,
    deletes: () => [],
    ran: () => [],
    blobs,
    room: () => (term.state === 'over' ? undefined : room) as TextRoom,
    entry,
    term: owner,
    ops: () => world.ops,
    request,
    write: writes.write,
    fresh,
    writeRow: (target, y, html) => reads.writeRow(target, { y, gen: room.gen, lineage: room.lineage, term: world.term, server: 'a', ops: 0 }, texts.hash(html)),
    retarget: (target, saved) => {
      heard.retargets.push({ target, saved })
      room.target = target
      saved && (room.saved = saved)
    },
    outside: next => heard.outside.push(next),
    gone: () => heard.gone++,
    refuse: holder => heard.refused.push(holder),
    higher: row => heard.higher.push(row),
    later: holder => heard.later.push(holder),
    credit: change => heard.credits.push(change),
    contributors: async (base, now, wait) => {
      step()
      heard.named.push({ base, now, wait })
      await world.naming
      return world.contributors
    },
    reportSaving: () => heard.reports.push(['saving']),
    reportSaved: item => heard.reports.push(['saved', item]),
    reportFailed: (status, holder) => heard.reports.push(['failed', status, holder.conn]),
    log: (event, fields) => heard.logs.push({ event, fields }),
  }
  const saver = createSaver(deps)
  const staleFrom = (since: number) => () => world.ops !== since
  const alice = connect('alice')

  function input(from = doc): SaveInput {
    return { y: Y.encodeStateAsUpdate(from), snapshot: Y.encodeSnapshot(Y.snapshot(from)), html: texts.toHtml(from) }
  }

  function write(next: string, into = doc) {
    into.transact(() => texts.replace(into, next), { source: 'window' })
  }

  await fresh(P, alice)
  calls.length = 0

  return {
    world,
    api,
    fake,
    calls,
    heard,
    room,
    doc,
    deps,
    alice,
    connect,
    origin,
    write,
    input,
    stored,
    rowOf,
    targetOf,
    writes: () => calls.filter(isWrite),
    save: (holder: Holder = alice, options?: SaveOptions) => saver.save(input(), holder, { stale: staleFrom(world.ops), ...options }),
    saveInput: (given: SaveInput, holder: Holder = alice, options?: SaveOptions) => saver.save(given, holder, { stale: staleFrom(world.ops), ...options }),
    lockOp() {
      world.ops++
    },
    moveTarget(target: Target, saved?: Saved) {
      world.ops++
      deps.retarget(target, saved)
    },
    fault(when: (call: Call) => boolean, then: Then, times = 1) {
      faults.push({ when, then, times })
    },
    hold(when: (call: Call) => boolean) {
      const gate = deferred()
      faults.push({ when, then: { wait: gate.promise }, times: 1 })
      return gate.resolve
    },
    versionsSeen: (iri: string) => seen.get(iri) ?? new Set<string>(),
    standDownAt(at: number) {
      sweep.at = sweep.steps + at
    },
    stoodDown: (): { sent: number, room: boolean, reports: unknown[][], retargets: number } | undefined => sweep.stood && { sent: sweep.sent - sweep.stood.sent, room: Y.equalSnapshots(Y.decodeSnapshot(sweep.stood.room), Y.snapshot(doc)), reports: heard.reports.slice(sweep.stood.reports), retargets: heard.retargets.length - sweep.stood.retargets },
  }
}

export type SavingWorld = Awaited<ReturnType<typeof createSavingWorld>>
