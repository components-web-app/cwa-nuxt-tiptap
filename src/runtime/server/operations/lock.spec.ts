import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ROOM, restore } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'

describe('the lock', () => {
  test('an op counts itself before its lock, and the lock names the room and an until 20 s ahead', async () => {
    const { world, unlocked } = ready()
    world.state.ops = 6
    const at = world.clock.now()
    world.start(restore())
    await world.advance(1000)

    expect([world.of('lock')[0], unlocked()?.ops]).toEqual([{ type: 'lock', opId: 'op-1', room: ROOM, until: at + 20_000 }, 7])
  })

  test('an op waits until every server with windows on the text has acked (10)', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.ackAfter = 700
    const at = world.clock.now()
    world.start(restore())
    for (let waited = 0; waited < 5000 && !world.of('go').length; waited += 100) {
      await world.advance(100)
    }

    expect(world.clock.now() - at).toBe(700)
  })

  test('with no server present, an op runs at once', async () => {
    const { world } = ready({ servers: [] })
    world.start(restore())
    await world.advance(0)

    expect(world.of('go').length).toBe(1)
  })

  test('a server that never acks aborts the op, unlocked with nothing changed: no save, no go, and the starter is failed (12)', async () => {
    const { world, unlocked } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.peers.get('a')!.type('<p>Start word</p>')
    const before = Y.encodeStateVector(world.doc)
    world.start(restore())
    await world.advance(10_000)

    expect([world.saves.length, world.of('go').length, world.of('fail'), world.writes.length, world.retargets.length, unlocked()?.notice, Y.encodeStateVector(world.doc)]).toEqual([0, 0, [{ type: 'fail', opId: 'op-1', reason: 'unanswered' }], 0, 0, undefined, before])
  })

  test('a server present when the acks are counted must ack, even one that came after the lock was sent', async () => {
    const { world } = ready({ servers: ['a'] })
    world.start(restore())
    world.state.present = ['a', 'c']
    await world.advance(10_000)

    expect([world.of('go').length, world.of('fail').map(({ reason }) => reason)]).toEqual([0, ['unanswered']])
  })

  test('an op waits for every server whose presence key names windows on the text, though the owner has not heard its presence yet', async () => {
    const { world } = ready({ servers: ['a', 'c'] })
    world.state.present = ['a']
    world.state.keyed = ['a', 'c']
    world.peers.get('c')!.ackAfter = 700
    const at = world.clock.now()
    world.start(restore())
    for (let waited = 0; waited < 5000 && !world.of('go').length; waited += 100) {
      await world.advance(100)
    }

    expect(world.clock.now() - at).toBe(700)
  })

  test('a server whose presence key names windows on the text that never acks aborts the op', async () => {
    const { world } = ready({ servers: ['a', 'c'] })
    world.state.present = ['a']
    world.state.keyed = ['c']
    world.peers.get('c')!.silent = true
    world.start(restore())
    await world.advance(10_000)

    expect([world.of('go').length, world.of('fail').map(({ reason }) => reason)]).toEqual([0, ['unanswered']])
  })

  test('the owner renews the lock every 5 s until its unlock, then stops (I9)', async () => {
    const { world } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(12_000)
    world.done('op-1', true)
    await world.advance(1000)
    const renewed = world.of('lock').length
    await world.advance(30_000)

    expect([renewed, world.of('lock').length, world.of('lock').map(({ until }) => until - world.of('lock')[0]!.until)]).toEqual([3, 3, [0, 5000, 10_000]])
  })

  test('an op whose done never comes still unlocks within 30 s of its go, so every lock ends (I9)', async () => {
    const { world, unlocked } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(29_000)
    const early = world.of('unlock').length
    await world.advance(2000)

    expect([early, unlocked()?.opId]).toEqual([0, 'op-1'])
  })

  test('an owner that stands down mid-op stops renewing and sends nothing more, so its lock ends by its until (I9, I8)', async () => {
    const { world } = ready()
    world.onGo = () => {}
    world.start(restore())
    await world.advance(1000)
    world.state.acting = false
    const sent = world.sent.length
    await world.advance(60_000)

    expect(world.sent.slice(sent)).toEqual([])
  })

  test('an owner that isn\'t acting fails a start without locking', async () => {
    const { world } = ready()
    world.state.acting = false
    world.start(restore())
    await world.advance(1000)

    expect([world.of('lock').length, world.of('fail').map(({ reason }) => reason)]).toEqual([0, ['stood down']])
  })

  test('the owner\'s own saves are held from the lock to the unlock', async () => {
    const { world } = ready()
    world.start(restore())
    await world.advance(1000)

    expect(world.holds).toEqual([true, false])
  })
})
