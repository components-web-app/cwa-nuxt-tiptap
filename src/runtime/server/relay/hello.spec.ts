import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createRelayWorld, roomAt } from '../../../../test/utils/relay-world'

const BASE = Y.encodeSnapshot(Y.emptySnapshot)

describe('a window\'s hello', () => {
  test('is asked of the owner, naming the window, its server and its room', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()

    alice.send({ type: 'hello' })
    await world.advance(0)

    expect(world.of('ask').map(({ server, conn, room }) => ({ server, conn, room }))).toEqual([{ server: 'a', conn: alice.id, room: alice.room }])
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

    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 4, base: BASE, notice: 'Published by Ann' }, 7)

    expect([alice.told('hello'), bob.told('hello')]).toEqual([[{ type: 'hello', gen: 0, ops: 4, base: BASE, notice: 'Published by Ann' }], []])
  })

  test('an answer to an ask from another server, or one already answered, is told to nobody', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: 'b:elsewhere:1', gen: 0, ops: 1, base: BASE })
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE })
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE })

    expect(alice.told('hello')).toHaveLength(1)
  })

  test('a window\'s hello asked before any owner listened is asked again of the new owner, and once answered is never asked again', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'owner', server: 'b' }, 2)
    const again = world.of('ask').map(({ id, conn, room, term }) => ({ id, conn, room, term }))
    await world.say({ type: 'hello', id: ask!.id, gen: 0, ops: 1, base: BASE })
    await world.say({ type: 'owner', server: 'c' }, 3)

    expect([again, world.of('ask').length, alice.told('hello')]).toEqual([[ask, ask].map(({ id, conn, room }, at) => ({ id, conn, room, term: at ? 2 : 0 })), 2, [{ type: 'hello', gen: 0, ops: 1, base: BASE }]])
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

  test('37: an answer on another lineage tells the window the owner\'s gen and closes its session', async () => {
    const world = await createRelayWorld()
    const alice = await world.open()
    alice.send({ type: 'hello' })
    await world.advance(0)
    const [ask] = world.of('ask')

    await world.say({ type: 'hello', id: ask!.id, gen: 2, ops: 1, base: BASE })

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
