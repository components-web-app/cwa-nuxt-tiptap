import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { ReadFailed } from '../owner/reads'
import { DRAFT, LIVE, publish, ROOM, restore } from '../../../../test/utils/ops-core'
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

describe('an outside op that takes nothing in', () => {
  const theirs = { gone: false as const, iri: LIVE, draft: false, version: 2, html: '<p>Theirs</p>', row: undefined, item: {} }
  const kinds = (world: ReturnType<typeof ready>['world']) => [...new Set(world.of('lock').map(({ opId }) => opId))].map(opId => opId.split(' ')[0])

  test('a server never answered is tried again, the text read afresh, until it takes the change in, with saves held until then while the room\'s target is already its version, as after a load', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    world.room.target = { ...world.room.target, version: 2, html: '<p>Theirs</p>' }
    pipeline.outside(theirs)
    await world.advance(3000)
    const waiting = [world.html(), world.holds.at(-1)]
    world.peers.get('b')!.silent = false
    world.api.set(LIVE, { draft: false, version: 3, html: '<p>Newer</p>' })
    await world.advance(5000)

    expect([waiting, world.html(), world.room.target.version, world.holds.at(-1), kinds(world)]).toEqual([['<p>Start</p>', true], '<p>Newer</p>', 3, false, ['outside', 'outside']])
  })

  test('a server never answered goes again before an op started while it ran', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    pipeline.outside(theirs)
    await world.advance(1000)
    world.peers.get('b')!.silent = false
    world.start(publish())
    await world.advance(10_000)

    expect(kinds(world)).toEqual(['outside', 'outside', 'op-1'])
  })

  test('a server never answered is tried at most 5 more times, 2 s after the first and each wait twice the last, and then its owner stands down with saves still held', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    world.room.target = { ...world.room.target, version: 2, html: '<p>Theirs</p>' }
    pipeline.outside(theirs)
    await world.advance(76_900)
    const before = [kinds(world).length, world.state.stoodDown]
    await world.advance(200)
    const after = [kinds(world).length, world.state.stoodDown, world.holds.at(-1), world.html()]
    await world.advance(120_000)

    expect([before, after, kinds(world).length]).toEqual([[6, false], [6, true, true, '<p>Start</p>'], 6])
  })

  test('its read the API failed is tried again', async () => {
    const { world, pipeline } = ready()
    const read = world.core.fresh
    world.core.fresh = async iri => Promise.reject(new ReadFailed(iri, 503))
    world.api.set(LIVE, { draft: false, version: 1, html: '<p>Start</p>', draftResource: DRAFT })
    world.api.set(DRAFT, { draft: true, version: 1, html: '<p>Theirs</p>' })
    pipeline.outside({ ...theirs, iri: DRAFT, draft: true, version: 1 })
    await world.advance(1000)
    const failed = [world.html(), world.holds.at(-1)]
    world.core.fresh = read
    await world.advance(5000)

    expect([failed, world.html(), world.room.target.iri]).toEqual([['<p>Start</p>', false], '<p>Theirs</p>', DRAFT])
  })

  test.each([
    ['refused is tried again, the text read once', 'refused', 1],
    ['whose outcome is unknown still takes the text in at once, never read again', 'unknown', 0],
  ] as const)('its edit\'s row write %s', async (_, written, read) => {
    const { world, pipeline } = ready()
    const write = world.core.writeRow
    const fresh = world.core.fresh
    let reads = 0
    world.core.writeRow = async () => written
    world.core.fresh = (iri) => {
      reads++
      return fresh(iri)
    }
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    pipeline.outside(theirs)
    await world.advance(1000)
    world.core.writeRow = write
    reads = 0
    await world.advance(5000)

    expect([world.html(), world.room.target.version, reads]).toEqual(['<p>Theirs</p>', 2, read])
  })

  test('a server never answered, tried again once the API holds the room\'s text once more, only moves the target and lets saves go', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    world.room.target = { ...world.room.target, version: 2, html: '<p>Theirs</p>' }
    pipeline.outside(theirs)
    await world.advance(3000)
    world.api.set(LIVE, { draft: false, version: 3, html: '<p>Start</p>' })
    await world.advance(5000)

    expect([world.html(), world.room.target.version, world.holds.at(-1), kinds(world)]).toEqual(['<p>Start</p>', 3, false, ['outside']])
  })

  test('a server never answered, while the room\'s target is an older version than its write, holds no saves while it waits, since they meet that write', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    pipeline.outside(theirs)
    await world.advance(3000)
    const waiting = [world.html(), world.holds.at(-1)]
    world.peers.get('b')!.silent = false
    await world.advance(5000)

    expect([waiting, world.html(), kinds(world)]).toEqual([['<p>Start</p>', false], '<p>Theirs</p>', ['outside', 'outside']])
  })

  test('a refusal heard while a server never answers goes before its next try, with saves held until the refusal ends', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    pipeline.outside(theirs)
    await world.advance(100)
    world.peers.get('b')!.silent = false
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    await world.advance(3400)
    const refused = [kinds(world), world.holds.indexOf(false), world.holds.length - 1]
    await world.advance(5000)

    expect([refused, kinds(world), world.html()]).toEqual([[['outside', 'refuse'], refused[2], refused[2]], ['outside', 'refuse', 'outside'], '<p>Theirs</p>'])
  })

  test('a refusal heard while a server never answers, with the room\'s target already its version, leaves saves held after the refusal until its next try takes the change in', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    world.room.target = { ...world.room.target, version: 2, html: '<p>Theirs</p>' }
    pipeline.outside(theirs)
    await world.advance(100)
    world.peers.get('b')!.silent = false
    pipeline.refuse('a1', [1], new Uint8Array(), new Uint8Array())
    await world.advance(3400)
    const refused = [kinds(world), world.holds.at(-1)]
    await world.advance(5000)

    expect([refused, kinds(world), world.html(), world.holds.at(-1)]).toEqual([[['outside', 'refuse'], true], ['outside', 'refuse', 'outside'], '<p>Theirs</p>', false])
  })

  test('a server never answered, whose owner stands down meanwhile, is not tried again', async () => {
    const { world, pipeline } = ready({ servers: ['a', 'b'] })
    world.peers.get('b')!.silent = true
    world.api.set(LIVE, { draft: false, version: 2, html: '<p>Theirs</p>' })
    world.room.target = { ...world.room.target, version: 2, html: '<p>Theirs</p>' }
    pipeline.outside(theirs)
    await world.advance(1000)
    world.state.acting = false
    await world.advance(10_000)

    expect([world.holds, kinds(world)]).toEqual([[true, false], ['outside']])
  })
})
