import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { HOCUSPOCUS_REDIS } from '../src/runtime/server/owner/hocuspocus'
import { createFakeRedis } from './utils/fake-redis'
import type { FakeRedis } from './utils/fake-redis'
import { createFakeClock } from './utils/fake-clock'
import { connectWindow, createFakeRooms as createRooms } from './utils/fake-rooms'
import { D, P, peer } from './utils/y-peers'
import { createOwnerSite, typeInto } from './utils/owner-site'

const ROOM = 'example.com/_api/component/html_contents/1#html@0'

const createFakeRooms = (redis: FakeRedis, server: string, load: (name: string) => Uint8Array | undefined) => createRooms(redis, server, load, createFakeClock(redis))
const textOf = (doc: Y.Doc) => doc.getXmlFragment('default').toString()

function stored(words: string[]) {
  const doc = new Y.Doc()
  words.forEach(word => typeInto(doc, word))
  return Y.encodeStateAsUpdate(doc)
}

describe('the fake Hocuspocus rooms', () => {
  test('a room whose last window leaves is unloaded, and the next window loads it again from the row, never the copy it had', async () => {
    let row = stored(['saved'])
    const rooms = createFakeRooms(createFakeRedis(), 'c', () => row)
    const first = rooms.seat(ROOM)
    typeInto(first.document, 'unsaved')
    first.leave()
    row = stored(['newer'])
    const next = rooms.seat(ROOM)

    expect([next.document === first.document, next.document.getXmlFragment('default').toString()]).toEqual([false, '<paragraph>newer</paragraph>'])
  })

  test('a room stays loaded while any window or direct connection still holds it, and is unloaded once none does', async () => {
    const rooms = createFakeRooms(createFakeRedis(), 'c', () => undefined)
    const one = rooms.seat(ROOM)
    const other = rooms.seat(ROOM)
    const direct = await rooms.open(ROOM)
    one.leave()
    one.leave()
    other.leave()
    const held = rooms.docs.get(ROOM)
    await direct.disconnect()

    expect([held === one.document, rooms.docs.has(ROOM)]).toEqual([true, false])
  })

  test('an unloaded room no longer shares its changes with the other servers', async () => {
    const redis = createFakeRedis()
    const [c, d] = [createFakeRooms(redis, 'c', () => undefined), createFakeRooms(redis, 'd', () => undefined)]
    const there = d.seat(ROOM)
    const gone = c.seat(ROOM)
    await new Promise(resolve => setTimeout(resolve, 0))
    gone.leave()
    typeInto(gone.document, 'late')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(there.document.getXmlFragment('default').toString()).toBe('')
  })

  test('a server\'s copy opened while another server holds the text waits for that server\'s state before it is handed over', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const [c, d] = [createRooms(redis, 'c', () => undefined, clock), createRooms(redis, 'd', () => undefined, clock)]
    typeInto((await d.open(ROOM)).document, 'there')
    redis.messages.hold()
    let handed = false
    const seat = c.seat(ROOM)
    seat.ready.then(() => handed = true)
    await clock.advance(HOCUSPOCUS_REDIS.awaitInitialSyncTimeout - 1)
    const waited = handed
    redis.messages.release()
    await clock.advance(0)

    expect([waited, handed, textOf(seat.document), c.behind(ROOM)]).toEqual([false, true, '<paragraph>there</paragraph>', false])
  })

  test('a server\'s copy whose wait for another server\'s state runs out is handed over as loaded, and counts as behind until that state comes', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const [c, d] = [createRooms(redis, 'c', () => stored(['saved']), clock), createRooms(redis, 'd', () => undefined, clock)]
    typeInto((await d.open(ROOM)).document, 'there')
    redis.messages.hold()
    let handed = false
    const seat = c.seat(ROOM)
    seat.ready.then(() => handed = true)
    await clock.advance(HOCUSPOCUS_REDIS.awaitInitialSyncTimeout)
    const timedOut = [handed, textOf(seat.document), c.behind(ROOM)]
    redis.messages.release()
    await clock.advance(0)

    expect([timedOut, c.behind(ROOM)]).toEqual([[true, '<paragraph>saved</paragraph>', true], false])
  })

  test('a server\'s copy opened while no other server holds the text is handed over at once', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const c = createRooms(redis, 'c', () => stored(['saved']), clock)
    redis.messages.hold()
    let handed = false
    const seat = c.seat(ROOM)
    seat.ready.then(() => handed = true)
    await clock.advance(0)

    expect([handed, c.behind(ROOM)]).toEqual([true, false])
  })

  test('once a server\'s Redis connection is back, its copies and the other servers\' send each other their states, and its copy counts as behind until it has theirs', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const [c, d] = [createRooms(redis, 'c', () => undefined, clock), createRooms(redis, 'd', () => undefined, clock)]
    const [here, there] = [(await c.open(ROOM)).document, (await d.open(ROOM)).document]
    await clock.advance(0)
    redis.disconnect(name => name === 'rooms:c')
    typeInto(here, 'here')
    typeInto(there, 'there')
    await clock.advance(0)
    const apart = [textOf(here), textOf(there)]
    redis.messages.hold()
    redis.reconnect(name => name === 'rooms:c')
    await clock.advance(0)
    const behind = c.behind(ROOM)
    redis.messages.release()
    await clock.advance(0)

    expect([apart, behind, textOf(here) === textOf(there), textOf(here).includes('here') && textOf(here).includes('there'), c.behind(ROOM)]).toEqual([['<paragraph>here</paragraph>', '<paragraph>there</paragraph>'], true, true, true, false])
  })

  test('a direct connection opened while another server holds the text is handed over only once it has that server\'s state', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const [c, d] = [createRooms(redis, 'c', () => undefined, clock), createRooms(redis, 'd', () => undefined, clock)]
    typeInto((await d.open(ROOM)).document, 'there')
    redis.messages.hold()
    let handed: string | undefined
    c.open(ROOM).then(direct => handed = textOf(direct.document))
    await clock.advance(0)
    const waited = handed
    redis.messages.release()
    await clock.advance(0)

    expect([waited, handed]).toEqual([undefined, '<paragraph>there</paragraph>'])
  })

  test('a window opened on a server while another server holds the text joins only once its server\'s copy has that server\'s state', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    site.redis.messages.hold()
    let joined = false
    const bob = await site.open('b', 'bob')
    bob.joined.then(() => joined = true)
    await site.settle()
    const waited = [joined, bob.html()]
    site.redis.messages.release()
    await site.settle()

    expect([waited, joined, bob.html()]).toEqual([[false, null], true, alice.html()])
  })
})

describe('a window connected to its server\'s room', () => {
  const line = (doc: Y.Doc) => (doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText

  test('a window whose merge fills its room\'s gap gets what the room then places', () => {
    const owner = peer(1)
    owner.set(D(P('alpha beta')), 'owner')
    const room = new Y.Doc({ gc: false })
    Y.applyUpdate(room, Y.encodeStateAsUpdate(owner.doc), 'redis')
    const old = peer(10, Y.encodeStateAsUpdate(owner.doc), new Y.Doc({ gc: false })).doc
    line(old).insert(10, ' mine')
    Y.applyUpdate(owner.doc, Y.encodeStateAsUpdate(old), 'conn')
    const other = peer(2, Y.encodeStateAsUpdate(owner.doc), new Y.Doc({ gc: false })).doc
    const before = Y.encodeStateVector(other)
    line(other).insert(15, ' theirs')
    Y.applyUpdate(room, Y.encodeStateAsUpdate(other, before), 'redis')
    const waited = !!room.store.pendingStructs
    const fresh = new Y.Doc({ gc: false })
    fresh.clientID = 12
    let unapplied = false
    connectWindow(fresh, room, 'w', { ids: new Set([10, 12]), unapplied: () => unapplied = true })

    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(old, Y.encodeStateVector(fresh)), 'merged')

    expect([waited, unapplied, fresh.store.pendingStructs, line(room).toString(), line(fresh).toString()]).toEqual([true, false, null, 'alpha beta mine theirs', 'alpha beta mine theirs'])
  })
})
