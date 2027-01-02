import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { REDIS } from '../../../../test/utils/fake-rooms'
import { createRelayWorld, roomAt, typeInto } from '../../../../test/utils/relay-world'

const BASE = Y.encodeSnapshot(Y.emptySnapshot)
const HOLDS = BASE

function ownerRoomAhead(room: Y.Doc, change: (doc: Y.Doc) => void) {
  const owner = new Y.Doc({ gc: false })
  Y.applyUpdate(owner, Y.encodeStateAsUpdate(room))
  change(owner)
  return owner
}

describe('a window\'s hello', () => {
  test('is asked of the owner, naming the window, its server and its room', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()

    alice.send({ type: 'hello' })
    await world.advance(0)

    expect(world.of('ask').map(({ server, conn, room }) => ({ server, conn, room }))).toEqual([{ server: 'a', conn: alice.id, room: alice.room }])
  })

  test('naming the ops its window saw, is asked of the owner naming them too, and one naming none names none', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()

    alice.send({ type: 'hello', after: 4 })
    alice.send({ type: 'hello' })
    await world.advance(0)

    expect(world.of('ask').map(ask => 'after' in ask ? ask.after : 'none')).toEqual([4, 'none'])
  })

  test('sent while its join is still being let in, as once it has synced before the relay holds it, is asked once it is in', async () => {
    const world = await createRelayWorld()
    await world.open()

    const bob = await world.open({ joining: window => window.send({ type: 'hello' }) })
    await world.advance(0)

    expect(world.of('ask').map(({ conn }) => conn)).toEqual([bob.id])
  })

  test('the owner\'s answer goes to that window only, as the hello it gave', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    const bob = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 4, base: BASE, holds: HOLDS, notice: 'Published by Ann' }, 7)

    expect([alice.told('hello'), bob.told('hello')]).toEqual([[{ type: 'hello', gen: 0, ops: 4, base: BASE, notice: 'Published by Ann' }], []])
  })

  test('the owner\'s answer passes on the latest Deletes that deleted the draft, what each recent op removed and which op left the notice', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    const ran = [{ ops: 4, saved: BASE, removed: HOLDS }]
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 4, base: BASE, holds: HOLDS, notice: 'Published by Ann', noticeOp: 'op-4', deletes: [{ ops: 3, opId: 'op-3', notice: 'Deleted by Bob' }], ran }, 7)

    expect(alice.told('hello')).toEqual([{ type: 'hello', gen: 0, ops: 4, base: BASE, notice: 'Published by Ann', noticeOp: 'op-4', deletes: [{ ops: 3, opId: 'op-3', notice: 'Deleted by Bob' }], ran }])
  })

  test('an answer to an ask from another server, or one already answered, is told to nobody', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: 'b:elsewhere:1', gen: 0, ops: 1, base: BASE, holds: HOLDS })
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE, holds: HOLDS })
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE, holds: HOLDS })

    expect(alice.told('hello')).toHaveLength(1)
  })

  test('a window\'s hello asked before any owner listened is asked again of the new owner, and once answered is never asked again', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const { id, conn, room } = world.of('ask')[0]!

    await world.say({ type: 'owner', server: 'b' }, 2)
    const again = world.of('ask').map(({ id, conn, room, term }) => ({ id, conn, room, term }))
    await world.say({ type: 'hello', id, gen: 0, ops: 1, base: BASE, holds: HOLDS })
    await world.say({ type: 'owner', server: 'c' }, 3)

    expect([again, world.of('ask').length, alice.told('hello')]).toEqual([[0, 2].map(term => ({ id, conn, room, term })), 2, [{ type: 'hello', gen: 0, ops: 1, base: BASE }]])
  })

  test('a window that left before its hello was answered is never asked for again', async () => {
    const world = await createRelayWorld()
    await world.open()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    alice.close()
    await world.advance(0)

    await world.say({ type: 'owner', server: 'b' }, 2)

    expect(world.of('ask')).toHaveLength(1)
  })

  test('is told to its window only once the room on its server holds the owner\'s room, an erase the owner made included', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.type('hello there')
    await world.advance(0)
    const owner = ownerRoomAhead(world.roomDoc(), doc => (((doc.getXmlFragment('default').get(0) as Y.XmlElement).get(0)) as Y.XmlText).delete(0, 6))
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE, holds: Y.encodeSnapshot(Y.snapshot(owner)) })
    const before = alice.told('hello').length
    Y.applyUpdate(world.roomDoc(), Y.encodeStateAsUpdate(owner), REDIS)
    await world.advance(0)

    expect([before, alice.told('hello').length]).toEqual([0, 1])
  })

  test('is told only after the room\'s document has been flushed to the windows on it', async () => {
    const told: number[] = []
    const seen: { hellos?: () => number } = {}
    const world = await createRelayWorld({ flush: async () => {
      seen.hellos && told.push(seen.hellos())
    } })
    const alice = await world.open()
    seen.hellos = () => alice.told('hello').length
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE, holds: HOLDS })

    expect([told, alice.told('hello').length]).toEqual([[0], 1])
  })

  test('that the room doesn\'t hold yet is asked again of a new owner, and its answer takes the place of the one still waiting', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')
    const ahead = ownerRoomAhead(world.roomDoc(), doc => typeInto(doc, 'lost with the old owner'))

    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE, holds: Y.encodeSnapshot(Y.snapshot(ahead)) })
    await world.say({ type: 'owner', server: 'b' }, 2)
    const asked = world.of('ask').map(({ id, term }) => ({ id, term }))
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 2, base: BASE, holds: HOLDS }, 2)
    Y.applyUpdate(world.roomDoc(), Y.encodeStateAsUpdate(ahead), REDIS)
    await world.advance(0)

    expect([asked, alice.told('hello').map(({ ops }) => ops)]).toEqual([[{ id: ask!.id, term: 0 }, { id: ask!.id, term: 2 }], [2]])
  })

  test('still waiting for the room is dropped when the window\'s room moves to a new lineage', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')
    const ahead = ownerRoomAhead(world.roomDoc(), doc => typeInto(doc, 'on the old lineage'))

    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE, holds: Y.encodeSnapshot(Y.snapshot(ahead)) })
    await world.say({ type: 'lineage', room: roomAt(1), gen: 1 })
    Y.applyUpdate(world.roomDoc(), Y.encodeStateAsUpdate(ahead), REDIS)
    await world.advance(0)

    expect([alice.told('hello'), alice.closed]).toEqual([[], 'lineage'])
  })

  test('37: an answer on another lineage tells the window the owner\'s gen and closes its session', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: ask!.id, gen: 2, ops: 1, base: BASE, holds: HOLDS })

    expect([alice.told('lineage'), alice.told('hello'), alice.closed]).toEqual([[{ type: 'lineage', gen: 2 }], [], 'lineage'])
  })
})

describe('a lineage', () => {
  test('37: the owner\'s new gen closes every session on an older gen, telling each the new gen, and leaves the new one\'s open', async () => {
    const world = await createRelayWorld()
    const old = await world.open({ gen: 0 })
    const fresh = await world.open({ gen: 1 })

    await world.say({ type: 'lineage', room: fresh.room, gen: 1 })

    expect([old.told('lineage'), old.closed, fresh.closed]).toEqual([[{ type: 'lineage', gen: 1 }], 'lineage', undefined])
  })

  test('37: a window joining an older gen than one the relay knows is told the new gen and closed', async () => {
    const world = await createRelayWorld()
    await world.open({ gen: 1 })
    await world.say({ type: 'lineage', room: roomAt(1), gen: 1 })

    const late = await world.open({ gen: 0 })

    expect([late.told('lineage'), late.closed, world.relay().holds(late.id)]).toEqual([[{ type: 'lineage', gen: 1 }], 'lineage', false])
  })

  test('a gen the relay learned while loading a room closes a join to an older one', async () => {
    const world = await createRelayWorld()
    world.relay().learn(world.text, 3)

    const late = await world.open({ gen: 2 })

    expect([late.told('lineage'), late.closed]).toEqual([[{ type: 'lineage', gen: 3 }], 'lineage'])
  })
})
