import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import type { DeletedAt, OpRan } from '../../co-editing/protocol'
import { decodeMessage, encodeMessage } from '../../co-editing/protocol'
import type { Fresh, Op, OpBody, Pipeline, TextRoom } from './core'
import { createOwnerSite, LIVE, rowFor } from '../../../../test/utils/owner-site'
import { createClaims } from './unsaved'
import { createHeard } from './messages'
import { createRoomEntry } from '../text/room-entry'
import { namesOf } from './names'
import { createPeople } from './people'
import { typedBy } from '../../../../test/utils/credits'
import { watchRoom } from '../../../../test/utils/room-watch'

const NAME = 'example.com/c/1#html@2'

function roomOf(): TextRoom {
  const doc = new Y.Doc({ gc: false })
  doc.getText('t').insert(0, 'Saved')
  watchRoom(doc, origin => origin === 'window')
  return { text: { site: 'example.com', iri: '/c/1', field: 'html' }, name: NAME, gen: 2, lineage: 'l', doc, target: { iri: '/c/2', draft: true, publishable: true, version: 1, html: '<p>Saved</p>', row: undefined }, saved: { y: Y.encodeStateAsUpdate(doc), snapshot: Y.snapshot(doc), html: '<p>Saved</p>' } }
}

function world({ loaded = true, fresh = { gone: false, iri: '/c/2', draft: true, version: 2, html: '<p>Saved</p>', row: undefined, item: {} } as Fresh } = {}) {
  let room: TextRoom | undefined = loaded ? roomOf() : undefined
  const sent: OpBody[] = []
  const pipeline = { start: vi.fn(), heard: vi.fn(), outside: vi.fn(), gone: vi.fn(), refuse: vi.fn(), open: vi.fn(), stop: vi.fn(), running: false, notice: { text: 'Published', opId: 'op-5' } as Pipeline['notice'] } satisfies Pipeline
  let deletes: DeletedAt[] = []
  let ran: OpRan[] = []
  let now = 0
  const clock = { now: () => now, after: () => () => {} }
  const people = createPeople({ server: 'a', clock, here: () => [] })
  const claims = createClaims({ server: 'a', clock, people })
  const saves: string[] = []
  const deps = { now: () => now, room: () => room, term: () => 5, ops: () => 7, deletes: () => deletes, ran: () => ran, entry: createRoomEntry({ term: { act: effect => effect(), check: () => {} }, origin: 'server' }), people, claims, pipeline, reads: { fresh: vi.fn(async (_iri: string) => fresh) }, changed: vi.fn(), save: vi.fn(async ({ conn }: { conn: string }) => {
    saves.push(`${conn} usable:${people.readers().some(({ conn: held }) => held === conn)}`)
    return 'saved' as const
  }), send: (message: OpBody) => sent.push(message), outranked: vi.fn() }
  const heard = createHeard(deps)
  loaded && heard.loaded()
  return { heard, sent, pipeline, deleted: (now: DeletedAt[]) => deletes = now, ranNow: (now: OpRan[]) => ran = now, people, claims, deps, saves, later: (ms: number) => (now += ms), room: () => room, load: (next = roomOf()) => {
    room = next
    heard.loaded()
  } }
}

const op = (message: Record<string, unknown>) => ({ term: 5, ...message }) as Op

describe('what a text\'s owner hears', () => {
  test('an owner hears what relays sent while it took the lease and loaded', async () => {
    const site = await createOwnerSite({ state: rowFor(['Start']) })
    const lease = site.redis.client('test:ghost')
    await lease.set(namesOf(site.text).lease, 'ghost:1', 'PX', 60_000)
    await site.open('a')
    const bob = await site.open('b')
    bob.type('Bye')
    await site.settle()
    await lease.del(namesOf(site.text).lease)

    site.server('a').owning.own(site.text)
    bob.close()
    await site.advance(1000)

    expect([site.stored(), site.writes().filter(({ url }) => url.endsWith(LIVE)).map(({ request }) => request.headers.cookie)]).toEqual(['<p>Start Bye</p>', [bob.cookie]])
  })

  test('an ask for the current room is answered with its generation, count of operations, last saved snapshot, the room\'s snapshot as it is now and the last op\'s notice', () => {
    const { heard, sent, room } = world()
    room()!.doc.transact(() => room()!.doc.getText('t').insert(5, ' and typed'), 'window')
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME }))

    expect(sent).toEqual([{ type: 'hello', id: 'w1', gen: 2, ops: 7, base: Y.encodeSnapshot(room()!.saved.snapshot), holds: Y.encodeSnapshot(Y.snapshot(room()!.doc)), notice: 'Published', noticeOp: 'op-5' }])
  })

  test('an ask is answered with what each recent op removed and the state its save held, once there was one', () => {
    const { heard, sent, ranNow } = world()
    const ran = [{ ops: 6, saved: new Uint8Array([1]), removed: new Uint8Array([2]) }, { ops: 7, saved: new Uint8Array([3]), removed: new Uint8Array([4]) }]
    ranNow(ran)
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME }))

    expect(sent).toMatchObject([{ type: 'hello', ops: 7, ran }])
  })

  test('an ask is answered with the records and Deletes of the ops it counts as finished alone, so an op still running is never heard as ended', () => {
    const { heard, sent, ranNow, deleted } = world()
    const record = (ops: number) => ({ ops, saved: new Uint8Array([ops]), removed: new Uint8Array([ops]) })
    ranNow([record(7), record(8)])
    deleted([{ ops: 6, opId: 'op-6' }, { ops: 8, opId: 'op-8' }])
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME }))

    expect(sent).toMatchObject([{ type: 'hello', ops: 7, ran: [record(7)], deletes: [{ ops: 6, opId: 'op-6' }] }])
  })

  test('an ask naming the ops its window saw is answered with the records of the ops after them alone', () => {
    const { heard, sent, ranNow } = world()
    const record = (ops: number) => ({ ops, saved: new Uint8Array([ops]), removed: new Uint8Array([ops]) })
    ranNow([record(5), record(6), record(7)])
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME, after: 5 }))
    heard.heard(op({ type: 'ask', id: 'w2', server: 'b', conn: 'c1', room: NAME, after: 7 }))

    expect([sent[0], 'ran' in sent[1]!]).toMatchObject([{ type: 'hello', ops: 7, ran: [record(6), record(7)] }, false])
  })

  test('an ask is answered with the latest Deletes that deleted the draft, each with its op count, op and notice, once there was one', () => {
    const { heard, sent, deleted } = world()
    deleted([{ ops: 4, opId: 'op-4' }, { ops: 6, opId: 'op-6', notice: 'Deleted by Ann' }])
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME }))

    expect(sent).toMatchObject([{ type: 'hello', ops: 7, notice: 'Published', noticeOp: 'op-5', deletes: [{ ops: 4, opId: 'op-4' }, { ops: 6, opId: 'op-6', notice: 'Deleted by Ann' }] }])
  })

  test('an ask, a claim or a presence for an older room is told the current generation, and the claim isn\'t counted', () => {
    const { heard, sent, claims } = world()
    const old = 'example.com/c/1#html@1'
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: old }))
    heard.heard(typedBy('b', 'c1', { room: old, term: 5 }))
    heard.heard(op({ type: 'here', server: 'b', conns: { c1: old, c2: NAME } }))

    expect([sent, claims.claimed('c1')]).toEqual([[1, 2, 3].map(() => ({ type: 'lineage', room: old, gen: 2 })), false])
  })

  test('asks heard before the room loads are answered once it has', () => {
    const { heard, sent, load } = world({ loaded: false })
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME }))
    const before = sent.length
    load()

    expect([before, sent.map(message => message.type)]).toEqual([0, ['hello']])
  })

  test('a server that doesn\'t get the lease stops listening to the relays', async () => {
    const site = await createOwnerSite({ servers: ['a'] })
    const probe = site.redis.client('test:probe')
    await probe.set(namesOf(site.text).lease, 'ghost:1', 'PX', 60_000)

    site.server('a').owning.own(site.text)
    await site.advance(1000)

    expect([site.owner('a'), await probe.publish(namesOf(site.text).op, 'x')]).toEqual([undefined, 0])
  })

  test('what relays sent before the room loaded is handled once it has, in the order heard', () => {
    const { heard, sent, pipeline, people, claims, load } = world({ loaded: false })
    people.here('b', { c1: NAME })
    const old = 'example.com/c/1#html@1'
    const [undo, seen] = [new Uint8Array([1]), new Uint8Array([2])]
    heard.heard(typedBy('b', 'c2', { room: old, term: 5 }))
    heard.heard(op({ type: 'refused', server: 'b', conn: 'c1', room: NAME, clientIds: [4], undo, seen, change: new Uint8Array(), copies: [7], why: 'unconfirmed' }))
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c3', room: NAME }))
    const before = [sent.length, pipeline.refuse.mock.calls.length, people.readers().length]
    load()

    expect([before, sent.map(message => message.type), pipeline.refuse.mock.calls, claims.claimed('c2'), people.readers()]).toEqual([[0, 0, 1], ['lineage', 'hello'], [['c1', [4], undo, seen, [7], 'unconfirmed']], false, []])
  })

  test('a leaver\'s last typing heard while the owner loads goes into the room and is saved as them once it has', async () => {
    const { heard, people, saves, room, load } = world({ loaded: false })
    const loading = roomOf()
    people.here('b', { c1: NAME })
    const other = new Y.Doc()
    Y.applyUpdate(other, loading.saved.y)
    other.getText('t').insert(5, ' and more')
    heard.heard(op({ type: 'left', server: 'b', conn: 'c1', room: NAME, update: Y.encodeStateAsUpdate(other, Y.encodeStateVector(loading.doc)) }))
    await Promise.resolve()
    const before = [loading.doc.getText('t').toString(), [...saves]]
    load(loading)
    await Promise.resolve()
    await Promise.resolve()

    expect([before, room()!.doc.getText('t').toString(), saves, people.readers()]).toEqual([['Saved', []], 'Saved and more', ['c1 usable:true'], []])
  })

  test('a refresh still reading holds back nothing heard after it', () => {
    const { heard, sent, deps } = world()
    deps.reads.fresh.mockImplementationOnce(() => new Promise<Fresh>(() => {}))
    heard.heard(op({ type: 'refresh', server: 'b', iri: '/c/1' }))
    heard.heard(op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME }))

    expect(sent.map(message => message.type)).toEqual(['hello'])
  })

  test('an owner that has let its text go handles nothing it hears after', () => {
    const { heard, pipeline } = world()
    heard.close()
    heard.heard(op({ type: 'start', opId: 'o', server: 'b', conn: 'c1', person: 'p1', user: '/_api/users/p1', op: { kind: 'publish', iri: '/c/1', targetIri: '/c/2' } }))

    expect(pipeline.start.mock.calls).toEqual([])
  })

  test('a claim of typing in the current room is counted, and may start a save', () => {
    const { heard, claims, deps } = world()
    heard.heard(typedBy('b', 'c1', { room: NAME, term: 5 }))

    expect([claims.claimed('c1'), deps.changed.mock.calls.length]).toEqual([true, 1])
  })

  test('a leaver\'s last typing goes into the room and is saved at once with their cookie, and only then are they let go', async () => {
    const { heard, people, saves, room } = world()
    people.here('b', { c1: NAME })
    const other = new Y.Doc()
    Y.applyUpdate(other, room()!.saved.y)
    other.getText('t').insert(5, ' and more')
    heard.heard(op({ type: 'left', server: 'b', conn: 'c1', room: NAME, update: Y.encodeStateAsUpdate(other, Y.encodeStateVector(room()!.doc)) }))
    await Promise.resolve()
    await Promise.resolve()

    expect([room()!.doc.getText('t').toString(), saves, people.readers()]).toEqual(['Saved and more', ['c1 usable:true'], []])
  })

  test('a refresh that finds the text\'s draft and live version gone runs the gone op, and one that finds only the draft gone takes the live text in from outside', async () => {
    const gone: Fresh = { gone: true }
    const live: Fresh = { gone: false, iri: '/c/1', draft: false, version: 4, html: '<p>Live</p>', row: undefined, item: {} }
    const deleted = world({ fresh: gone })
    const drafted = world()
    drafted.deps.reads.fresh.mockImplementation(async (iri: string) => (iri === '/c/1' ? live : gone))
    ;[deleted, drafted].forEach(({ heard }) => heard.heard(op({ type: 'refresh', server: 'b', iri: '/c/1' })))
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))

    expect([deleted.pipeline.gone.mock.calls.length, deleted.pipeline.outside.mock.calls.length, drafted.pipeline.gone.mock.calls.length, drafted.pipeline.outside.mock.calls]).toEqual([1, 0, 0, [[live]]])
  })

  test('a refresh that finds the draft gone and cannot read the live version changes nothing and throws nothing', async () => {
    const { heard, pipeline, deps } = world()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    deps.reads.fresh.mockImplementation(async (iri: string) => {
      if (iri === '/c/1') {
        throw new Error('Reading /c/1 answered 0')
      }
      return { gone: true }
    })
    heard.heard(op({ type: 'refresh', server: 'b', iri: '/c/1' }))
    await new Promise(resolve => setImmediate(resolve))
    await new Promise(resolve => setImmediate(resolve))
    process.off('unhandledRejection', unhandled)

    expect([pipeline.gone.mock.calls.length, pipeline.outside.mock.calls.length, unhandled.mock.calls.length]).toEqual([0, 0, 0])
  })

  test('a refresh runs an outside op only when the stored HTML isn\'t the room\'s last saved HTML', async () => {
    const same = world()
    const other = world({ fresh: { gone: false, iri: '/c/2', draft: true, version: 3, html: '<p>Elsewhere</p>', row: undefined, item: {} } })
    ;[same, other].forEach(({ heard }) => heard.heard(op({ type: 'refresh', server: 'b', iri: '/c/1' })))
    await new Promise(resolve => setImmediate(resolve))

    expect([same.pipeline.outside.mock.calls.length, other.pipeline.outside.mock.calls.length, other.deps.reads.fresh.mock.calls[0]]).toEqual([0, 1, ['/c/2']])
  })

  test.each([
    ['runs nothing when the room\'s new target holds its new last saved HTML', '<p>Saved more</p>', 0],
    ['runs an outside op on that read when it holds other HTML', '<p>Elsewhere</p>', 1],
  ])('a refresh whose read of the old target returns after a save moved the room on reads the room\'s new target again, and %s', async (_name, html, outsides) => {
    const { heard, pipeline, deps, room } = world()
    let release!: (fresh: Fresh) => void
    deps.reads.fresh.mockImplementationOnce(() => new Promise<Fresh>((resolve) => {
      release = resolve
    }))
    heard.heard(op({ type: 'refresh', server: 'b', iri: '/c/1' }))
    const moved = room()!
    moved.target = { ...moved.target, iri: '/c/3', version: 1, html: '<p>Saved more</p>' }
    moved.saved = { ...moved.saved, html: '<p>Saved more</p>' }
    const again: Fresh = { gone: false, iri: '/c/3', draft: true, version: 1, html, row: undefined, item: {} }
    deps.reads.fresh.mockImplementationOnce(async () => again)
    release({ gone: false, iri: '/c/2', draft: true, version: 1, html: '<p>Saved</p>', row: undefined, item: {} })
    await new Promise(resolve => setImmediate(resolve))

    expect([deps.reads.fresh.mock.calls, pipeline.outside.mock.calls]).toEqual([[['/c/2'], ['/c/3']], outsides ? [[again]] : []])
  })

  test('a refused connection is let go and its unsaved typing handed to the refuse op', () => {
    const { heard, pipeline, people } = world()
    people.here('b', { c1: NAME })
    const [undo, seen] = [new Uint8Array([1]), new Uint8Array([2])]
    heard.heard(op({ type: 'refused', server: 'b', conn: 'c1', room: NAME, clientIds: [4], undo, seen, change: new Uint8Array(), copies: [7], why: 'unconfirmed' }))

    expect([pipeline.refuse.mock.calls, people.readers()]).toEqual([[['c1', [4], undo, seen, [7], 'unconfirmed']], []])
  })

  test('any message naming a term above this owner\'s outranks it at once, unacted on, and one at or below its term doesn\'t', () => {
    const { heard, deps, pipeline } = world()
    const start = (opId: string, term: number) => op({ type: 'start', opId, server: 'b', conn: 'c1', person: 'p1', user: '/_api/users/p1', op: { kind: 'publish', iri: '/c/1', targetIri: '/c/2' }, term })
    heard.heard(op({ type: 'owner', server: 'b', term: 5 }))
    heard.heard(start('older', 4))
    heard.heard(start('same', 5))
    heard.heard(start('newer', 6))

    expect([deps.outranked.mock.calls, pipeline.start.mock.calls.map(([started]) => started.opId)]).toEqual([[[6]], ['older', 'same']])
  })

  test('an owner outranked by a message stops, raises the term counter to that term, frees the lease and takes the text again at once above it', async () => {
    const stoodDown = vi.fn()
    const site = await createOwnerSite({ hooks: () => ({ stoodDown }) })
    await site.open('a')
    await site.advance(1000)
    const names = namesOf(site.text)
    await site.redis.client('test:say').publish(names.op, encodeMessage('op', { type: 'here', server: 'c', conns: {}, term: 7 }))
    await site.settle()
    const stopped = [stoodDown.mock.calls.length, site.owner('a')?.term, await site.lease(), await site.redis.client('test:get').get(names.term)]
    await site.advance(5000)

    expect([stopped, site.owners().map(name => site.owner(name)?.term)]).toEqual([[1, 8, 'a:8', '8'], [8]])
  })

  test('the same op message heard from this server\'s relay and over Redis counts once, and again after 5 s', () => {
    const { heard, pipeline, sent, later } = world()
    const start = op({ type: 'start', opId: 'o', server: 'b', conn: 'c1', person: 'p1', user: '/_api/users/p1', op: { kind: 'publish', iri: '/c/1', targetIri: '/c/2' } })
    const ask = op({ type: 'ask', id: 'w1', server: 'b', conn: 'c1', room: NAME })
    ;[start, start, ask, ask].forEach(message => heard.heard(message))
    const once = [pipeline.start.mock.calls.length, sent.length]
    later(5000)
    heard.heard(ask)

    expect([once, sent.length]).toEqual([[1, 1], 2])
  })

  test('a claim of typing repeated after a save still counts, so that typing is saved as its typist', () => {
    const { heard, claims } = world()
    const typed = typedBy('b', 'c1', { room: NAME, term: 5 })
    heard.heard(typed)
    claims.saved(0, Y.emptySnapshot)
    heard.heard(typed)

    expect(claims.claimed('c1')).toBe(true)
  })

  test('a connection closed by a refusal is never the typist again, even when its server lists it once more', () => {
    const { heard, claims } = world()
    heard.heard(op({ type: 'here', server: 'b', conns: { c1: NAME } }))
    heard.heard(typedBy('b', 'c1', { room: NAME, term: 5 }))
    const before = claims.typist()
    heard.heard(op({ type: 'refused', server: 'b', conn: 'c1', room: NAME, clientIds: [4], undo: new Uint8Array([1]), seen: new Uint8Array([2]), change: new Uint8Array(), copies: [] }))
    heard.heard(op({ type: 'here', server: 'b', conns: { c1: NAME } }))

    expect([before, claims.typist()]).toEqual([{ server: 'b', conn: 'c1' }, undefined])
  })

  test('a closed connection that types again is open again, and its claim counts', async () => {
    const { heard, claims } = world()
    heard.heard(op({ type: 'here', server: 'b', conns: { c1: NAME } }))
    heard.heard(op({ type: 'left', server: 'b', conn: 'c1', room: NAME, update: Y.encodeStateAsUpdate(new Y.Doc()) }))
    await new Promise(resolve => setTimeout(resolve, 0))
    const closed = claims.typist()
    heard.heard(typedBy('b', 'c1', { room: NAME, term: 5 }))

    expect([closed, claims.typist()]).toEqual([undefined, { server: 'b', conn: 'c1' }])
  })

  test('a refused connection\'s later claim of typing is never taken, so it is never saved as again', () => {
    const { heard, claims } = world()
    heard.heard(op({ type: 'here', server: 'b', conns: { c1: NAME } }))
    heard.heard(op({ type: 'refused', server: 'b', conn: 'c1', room: NAME, clientIds: [4], undo: new Uint8Array([1]), seen: new Uint8Array([2]), change: new Uint8Array(), copies: [] }))
    heard.heard(typedBy('b', 'c1', { room: NAME, term: 5 }))

    expect([claims.typist(), claims.claimed('c1')]).toEqual([undefined, false])
  })

  test('a leaver\'s claim goes as soon as it has left, while the save made as them is still out', () => {
    const { heard, claims, deps } = world()
    deps.save.mockReturnValueOnce(new Promise(() => {}))
    heard.heard(typedBy('b', 'c1', { room: NAME, term: 5 }))
    heard.heard(op({ type: 'left', server: 'b', conn: 'c1', room: NAME, update: Y.encodeStateAsUpdate(new Y.Doc()) }))

    expect([deps.save.mock.calls.length, claims.claimed('c1')]).toEqual([1, false])
  })

  test('a refusal naming an older room is ignored, so its undo never brings that room\'s text into this one', () => {
    const { heard, pipeline } = world()
    heard.heard(op({ type: 'refused', server: 'b', conn: 'c1', room: 'example.com/c/1#html@1', clientIds: [4], undo: new Uint8Array([1]), seen: new Uint8Array([2]), change: new Uint8Array(), copies: [] }))

    expect(pipeline.refuse.mock.calls).toEqual([])
  })

  test('a start of a kind this owner no longer runs, from an old relay, is never run, and what comes after it still is', () => {
    const { heard, pipeline } = world()
    const old = decodeMessage('op', JSON.stringify({ type: 'start', term: 5, opId: 'keep-1', server: 'b', conn: 'c1', person: 'p1', user: '/_api/users/p1', op: { kind: 'keep', room: NAME, update: 'AA==', seen: 'AA==' } }))

    heard.heard(old!)
    heard.heard(op({ type: 'start', opId: 'o', server: 'b', conn: 'c1', person: 'p1', user: '/_api/users/p1', op: { kind: 'publish', iri: '/c/1', targetIri: '/c/2' } }))

    expect([old?.type, pipeline.start.mock.calls.map(([started]) => started.opId)]).toEqual(['start', ['o']])
  })

  test('operations go to the pipeline', () => {
    const { heard, pipeline } = world()
    heard.heard(op({ type: 'start', opId: 'o', server: 'b', conn: 'c1', person: 'p1', user: '/_api/users/p1', op: { kind: 'publish', iri: '/c/1', targetIri: '/c/2' } }))
    heard.heard(op({ type: 'done', server: 'b', opId: 'o', ok: true, person: 'p1' }))

    expect([pipeline.start.mock.calls.length, pipeline.heard.mock.calls.length]).toEqual([1, 1])
  })
})
