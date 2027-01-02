// A fake owner core for the operation pipeline's specs: one room on a real Yjs document, watched for changes outside room entry, the owner's term guards over a flag a test turns off or stands down at the n-th await of an op, with its requests, row writes, saves and messages answered as the owner's are after a term ends and any effect asked after recorded, the API's versions and rows in memory, a bus that records what the owner sends, and linked servers whose documents ack a lock with their own state vector.
import * as Y from 'yjs'
import type { DeletedAt, Messages, Operation } from '../../src/runtime/co-editing/protocol'
import { createTexts } from '../../src/runtime/server/text/text'
import type { Fresh, Html, OpBody, OwnerCore, SaveInput, SaveOutcome, Saved, Target, TextRoom, Pipeline } from '../../src/runtime/server/owner/core'
import type { Holder } from '../../src/runtime/server/saving/proxy'
import type { Row } from '../../src/runtime/server/text/state-row'
import type { OwnerRequest } from '../../src/runtime/server/linking/relay-write'
import { createOpsCounter } from '../../src/runtime/server/owner/ops-counter'
import { createFakeRedis } from './fake-redis'
import { createFakeClock } from './fake-clock'
import { watchRoom } from './room-watch'
import { createRoomEntry } from '../../src/runtime/server/text/room-entry'
import type { Change } from '../../src/runtime/server/saving/contributors'
import { guardsOf, Stopped } from '../../src/runtime/server/owner/term'

export const LIVE = '/_/components/text'
export const DRAFT = '/_/components/text-draft'
export const ROOM = `site.test${LIVE}#html@0`
export const texts = createTexts([])

type Op = Messages['op']
type Sent<T extends OpBody['type']> = Extract<OpBody, { type: T }>
export type Version = { draft: boolean, version: number, html: Html, row?: Row, draftResource?: string }
export type Written = { iri: string, forVersion: number, y: Uint8Array, html: Html, hash: string, created: boolean, gen: number, lineage: string, state: string, deletes?: DeletedAt[] }

export interface Peer {
  server: string
  conns: string[]
  doc: Y.Doc
  held: Uint8Array[]
  hold: boolean
  ackAfter: number
  silent: boolean
  type: (html: string) => void
  deliver: () => void
}

export const htmlOf = (doc: Y.Doc) => texts.toHtml(doc)

export function docOf(y: Uint8Array) {
  const doc = new Y.Doc({ gc: false })
  Y.applyUpdate(doc, y)
  return doc
}

export function createOpsWorld({ html = '<p>Start</p>', draft, publishable = true, servers = ['a'], stored }: { html?: string, draft?: string, publishable?: boolean, servers?: string[], stored?: (html: string) => string } = {}) {
  const siteTexts = stored ? createTexts([{ toStoredHtml: stored }]) : texts
  const clock = createFakeClock(createFakeRedis())
  const doc = new Y.Doc({ gc: false })
  doc.transact(() => texts.replace(doc, html), 'seed')
  watchRoom(doc, origin => origin === 'seed' || !!(origin as { peer?: string } | null)?.peer)
  const api = new Map<string, Version>([[LIVE, { draft: false, version: 1, html }]])
  draft && api.set(DRAFT, { draft: true, version: 1, html })
  const sent: OpBody[] = []
  const writes: Written[] = []
  const saves: { input: SaveInput, holder?: Holder, html: Html }[] = []
  const retargets: Target[] = []
  const holds: boolean[] = []
  const credits: { change: Change }[] = []
  const logs: { event: string, fields?: Record<string, unknown> }[] = []
  const state = { acting: true, ops: 0, typist: { server: 'a', conn: 'a1' } as Holder | undefined, history: 'Ann' as string | undefined, present: [...servers], keyed: [] as string[], stoodDown: false, erased: Y.createDeleteSet() }
  let pipeline: Pipeline | undefined
  const term = guardsOf(() => state.acting)
  const sweep = { at: 0, steps: 0, stood: undefined as { room: Uint8Array, target: Target, saved: Saved } | undefined, after: [] as string[] }
  const step = () => {
    if (++sweep.steps === sweep.at) {
      sweep.stood = { room: Y.encodeSnapshot(Y.snapshot(doc)), target: room.target, saved: room.saved }
      state.acting = false
    }
  }
  const asked = (effect: string) => {
    sweep.stood && sweep.after.push(effect)
  }
  async function answered<T>(effect: string, stopped: () => T, work: () => T | Promise<T>): Promise<T> {
    asked(effect)
    if (!state.acting) {
      return stopped()
    }
    step()
    await Promise.resolve()
    return state.acting ? work() : stopped()
  }
  async function heard<T>(work: () => T | Promise<T>): Promise<T> {
    step()
    await Promise.resolve()
    return work()
  }
  const stop = (): never => {
    throw new Stopped()
  }
  const snapshot = () => Y.snapshot(doc)
  const room: TextRoom = {
    text: { site: 'site.test', iri: LIVE, field: 'html' },
    name: ROOM,
    gen: 0,
    lineage: 'lineage-1',
    doc,
    target: { iri: draft ? DRAFT : LIVE, draft: !!draft, publishable, version: 1, html, row: undefined },
    saved: { y: Y.encodeStateAsUpdate(doc), snapshot: snapshot(), html },
  }

  const peers = new Map<string, Peer>()
  function peer(server: string, conns = [`${server}1`]): Peer {
    const peerDoc = new Y.Doc({ gc: false })
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(doc), 'sync')
    const made: Peer = {
      server,
      conns,
      doc: peerDoc,
      held: [],
      hold: false,
      ackAfter: 0,
      silent: false,
      type: next => peerDoc.transact(() => texts.replace(peerDoc, next), 'typing'),
      deliver: () => made.held.splice(0).forEach(update => Y.applyUpdate(doc, update, { peer: server })),
    }
    peerDoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'sync') {
        made.hold ? made.held.push(update) : Y.applyUpdate(doc, update, { peer: server })
      }
    })
    peers.set(server, made)
    return made
  }
  servers.forEach(server => peer(server))

  const persons = new Map<string, string>()
  const acked = new Set<string>()
  const deliver = (message: Parameters<Pipeline['heard']>[0]) => {
    step()
    pipeline?.heard(message)
  }
  const ack = (made: Peer, opId: string) => deliver({ type: 'ack', term: 1, opId, server: made.server, conns: made.conns, sv: Y.encodeStateVector(made.doc), seen: Y.encodeSnapshot(Y.snapshot(made.doc)) })

  const world = {
    clock,
    ran: () => deletes.ran(),
    finished: () => deletes.finished(),
    doc,
    room,
    api,
    sent,
    writes,
    saves,
    retargets,
    holds,
    credits,
    logs,
    state,
    peers,
    peer,
    saving: async (input: SaveInput, _holder?: Holder): Promise<SaveOutcome> => {
      const target = room.target
      if (input.html === room.saved.html) {
        return 'nothing'
      }
      const known = api.get(target.iri)!
      api.set(target.iri, { ...known, version: known.version + 1, html: input.html })
      room.target = { ...target, version: known.version + 1, html: input.html }
      room.saved = { y: input.y, snapshot: Y.decodeSnapshot(input.snapshot), html: input.html }
      return 'saved'
    },
    onGo: (opId: string, person: string) => world.done(opId, true, person),
    of: <T extends OpBody['type']>(type: T) => sent.filter((message): message is Sent<T> => message.type === type),
    attach(made: Pipeline) {
      pipeline = made
      return made
    },
    standDownAt(at: number) {
      sweep.at = sweep.steps + at
    },
    stoodDown: (): { after: string[], room: boolean, target: boolean, saved: boolean } | undefined => sweep.stood && { after: sweep.after, room: Y.equalSnapshots(Y.decodeSnapshot(sweep.stood.room), Y.snapshot(doc)), target: room.target === sweep.stood.target, saved: room.saved === sweep.stood.saved },
    done: (opId: string, ok: boolean, person = 'admin', left?: true) => deliver({ type: 'done', term: 1, server: 'a', opId, ok, person, ...(left && { left }) }),
    start(op: Operation, { opId = 'op-1', person = 'admin', server = 'a', conn = 'a-admin', user }: { opId?: string, person?: string, server?: string, conn?: string, user?: string } = {}) {
      persons.set(opId, person)
      pipeline!.start({ type: 'start', term: 1, server, conn, person, user: user ?? `/_api/_/users/${person}`, opId, op })
    },
    html: () => siteTexts.toHtml(doc),
    advance: (ms: number) => clock.advance(ms),
  }

  const origin = { source: 'owner' }
  const deletes = createOpsCounter({ redis: { get: async () => null, incr: async () => ++state.ops }, key: 'deletes' })
  const core: OwnerCore = {
    text: room.text,
    server: 'a',
    clock,
    texts: siteTexts,
    term,
    ops: () => state.ops,
    nextOps: () => heard(() => deletes.next()),
    deletes: () => deletes.deletes(),
    deleted: deletes.deleted,
    ran: deletes.opRan,
    ended: deletes.opEnded,
    send: message => term.act(() => {
      asked(message.type)
      sent.push(message)
      if (message.type === 'lock') {
        peers.forEach((made) => {
          const key = `${made.server} ${message.opId}`
          if (made.silent || acked.has(key)) {
            return
          }
          acked.add(key)
          clock.after(made.ackAfter, () => ack(made, message.opId))
        })
      }
      if (message.type === 'go') {
        const person = persons.get(message.opId) ?? 'admin'
        clock.after(0, () => world.onGo(message.opId, person))
      }
    }),
    room: () => room,
    entry: createRoomEntry({ term, origin }),
    present: () => state.present,
    keyed: () => heard(() => state.keyed),
    hold: on => holds.push(on),
    save: (input, holder) => answered('save', () => 'stopped' as const, () => {
      saves.push({ input, holder, html: input.html })
      return world.saving(input, holder)
    }),
    typist: () => state.typist,
    erasedBesides: () => state.erased,
    credit: (change) => {
      credits.push({ change })
    },
    fresh: iri => answered('fresh', stop, (): Fresh => {
      const known = api.get(iri)
      return known ? { gone: false, iri, draft: known.draft, version: known.version, html: known.html, row: known.row, item: { '@id': iri, ...(known.draftResource && { draftResource: known.draftResource }) } } : { gone: true }
    }),
    request: (build: OwnerRequest) => answered('request', stop, () => build.kind === 'history' && state.history !== undefined
      ? { status: 200, body: { entries: [{ user: { username: state.history } }] } }
      : { status: 403 }),
    writeRow: (target, y, written, { gen, lineage } = room) => answered('writeRow', stop, () => {
      writes.push({ iri: target.iri, forVersion: target.version, y, html: written, hash: texts.hash(written), created: !target.row, gen, lineage, state: '', deletes: deletes.kept() })
      const row: Row = { iri: `${target.iri}/row`, version: writes.length, forVersion: target.version, htmlHash: texts.hash(written), state: '', y, gen, lineage, term: 1, server: 'a', ops: state.ops }
      const known = api.get(target.iri)
      known && api.set(target.iri, { ...known, row })
      return row
    }),
    restoreRow: (target, before) => answered('restoreRow', stop, () => {
      writes.push({ iri: target.iri, forVersion: target.version, y: before.y, html: target.html, hash: before.htmlHash, created: !target.row, gen: before.gen, lineage: before.lineage, state: before.state })
      const row: Row = { ...before, iri: `${target.iri}/row`, version: writes.length }
      const known = api.get(target.iri)
      known && api.set(target.iri, { ...known, row })
      return row
    }),
    apart: () => heard(() => ({ gen: room.gen + 1, lineage: 'lineage-apart' })),
    retarget: (target, saved?: Saved) => {
      asked('retarget')
      retargets.push(target)
      room.target = target
      saved && (room.saved = saved)
    },
    reportSaved: () => term.act(() => asked('reportSaved')),
    standDown() {
      state.acting = false
      state.stoodDown = true
    },
    log: (event, fields) => void logs.push({ event, fields }),
  }

  return Object.assign(world, { core })
}

export type OpsWorld = ReturnType<typeof createOpsWorld>

export const restore = (iri = LIVE) => ({ kind: 'restore' as const, iri: LIVE, targetIri: iri })
export const publish = () => ({ kind: 'publish' as const, iri: LIVE, targetIri: DRAFT })
export const deleteDraft = () => ({ kind: 'delete' as const, iri: LIVE, targetIri: DRAFT })

export function wordsIn(y: Uint8Array) {
  const doc = docOf(y)
  const html = texts.toHtml(doc)
  doc.destroy()
  return html
}

export function applyUnlock(peerDoc: Y.Doc, unlock: Sent<'unlock'>) {
  Y.applyUpdate(peerDoc, unlock.edit, 'sync')
  return texts.toHtml(peerDoc)
}

export type { Op }
