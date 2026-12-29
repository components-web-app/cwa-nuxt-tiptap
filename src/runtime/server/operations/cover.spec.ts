import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { DRAFT, publish, restore, wordsIn } from '../../../../test/utils/ops-core'
import { ready } from '../../../../test/utils/ops-run'

const words = (html: string | null | undefined) => html?.match(/\w+/g)?.filter(word => word !== 'p').sort()

async function untilGo(world: ReturnType<typeof ready>['world']) {
  const at = world.clock.now()
  for (let waited = 0; waited < 5000 && !world.of('go').length && !world.of('unlock').length; waited += 100) {
    await world.advance(100)
  }
  return world.clock.now() - at
}

describe('the cover', () => {
  test('typing sent before the lock is in the cut save, even when it reaches the owner after the lock, on either server (9)', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    const [a, b] = [world.peers.get('a')!, world.peers.get('b')!]
    a.hold = true
    b.hold = true
    a.type('<p>Start one</p>')
    b.type('<p>two Start</p>')
    world.start(restore())
    world.clock.after(600, () => a.deliver())
    world.clock.after(900, () => b.deliver())
    const waited = await untilGo(world)

    expect([waited, words(world.saves[0]?.html), words(wordsIn(world.saves[0]!.input.y))]).toEqual([900, ['Start', 'one', 'two'], ['Start', 'one', 'two']])
  })

  test('an erase sent before the lock is out of a Publish\'s cut save, even when only the erase reaches the owner after the lock', async () => {
    const { world } = ready({ html: '<p>Start gone</p>', draft: DRAFT })
    const a = world.peers.get('a')!
    a.hold = true
    a.type('<p>Start</p>')
    world.start(publish())
    world.clock.after(600, () => a.deliver())
    const waited = await untilGo(world)

    expect([waited, words(world.saves[0]?.html)]).toEqual([600, ['Start']])
  })

  test('an op waits until the owner holds every server\'s typing from before the lock, and goes at once when it does (10)', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    world.start(restore())
    await world.advance(0)

    expect([world.of('go').length, world.of('cut')]).toEqual([1, []])
  })

  test('a server whose typing from before the lock doesn\'t reach the owner in 2 s has its windows cut, and the op goes on without it (11, the owner\'s side)', async () => {
    const { world } = ready({ servers: ['a', 'b'] })
    const b = world.peers.get('b')!
    b.conns = ['b1', 'b2']
    b.hold = true
    b.type('<p>Start lost</p>')
    world.start(restore())
    const waited = await untilGo(world)

    expect([waited, world.of('cut'), world.saves.map(({ html }) => html)]).toEqual([2000, [{ type: 'cut', opId: 'op-1', conns: ['b1', 'b2'] }], ['<p>Start</p>']])
  })

  test('a second ack from a server, for a window that joined during the lock, is covered too (14, the owner\'s side)', async () => {
    const { world, pipeline } = ready({ servers: ['a'] })
    const a = world.peers.get('a')!
    const late = world.peer('late')
    world.peers.delete('late')
    a.hold = true
    late.hold = true
    a.type('<p>Start one</p>')
    world.start(restore())
    await world.advance(100)
    late.type('<p>Start joined</p>')
    pipeline.heard({ type: 'ack', term: 1, opId: 'op-1', server: 'a', conns: ['a2'], sv: Y.encodeStateVector(late.doc), seen: Y.encodeSnapshot(Y.snapshot(late.doc)) })
    world.clock.after(100, () => a.deliver())
    world.clock.after(400, () => late.deliver())
    const waited = await untilGo(world)

    expect([waited, words(world.saves.at(-1)?.html), world.of('cut')]).toEqual([400, ['Start', 'joined', 'one'], []])
  })
})
