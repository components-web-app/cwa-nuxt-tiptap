import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { roomName } from '../../co-editing/room-name'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { Window } from '../../../../test/utils/owner-site'
import { answersLocks } from '../../../../test/utils/owner-ops'

const room = (gen: number) => roomName({ site: SITE, iri: LIVE, field: 'html', gen })

async function unloadedThenReopening() {
  const site = await createOwnerSite()
  const alice = await site.open('a', 'alice')
  const bob = await site.open('a', 'bob')
  await site.advance(1000)
  alice.type('saved')
  await site.advance(3000)
  alice.close()
  bob.close()
  await site.advance(30_000)
  const unloaded = [site.owners(), await site.lease()]
  let release = () => {}
  const loading = new Promise<void>(resolve => release = resolve)
  site.opening = () => loading
  return { site, unloaded, release }
}

const told = (window: Window, type: string) => window.inbox.filter(message => message.type === type)

describe('windows rejoining a text whose room the owner is still loading', () => {
  test('each gets its hello once the load is done', async () => {
    const { site, unloaded, release } = await unloadedThenReopening()
    const alice = answersLocks(await site.open('a', 'alice'))
    const bob = answersLocks(await site.open('a', 'bob'))
    alice.send({ type: 'hello' })
    bob.send({ type: 'hello' })
    await site.advance(500)
    const before = [told(alice, 'hello').length, told(bob, 'hello').length, !!site.owner('a')?.room()]

    release()
    await site.advance(10_000)

    expect([unloaded, before, told(alice, 'hello').length, told(bob, 'hello').length]).toEqual([[[], null], [0, 0, false], 1, 1])
  })

  test('a Keep mine started before the load is done is answered', async () => {
    const { site, release } = await unloadedThenReopening()
    const alice = answersLocks(await site.open('a', 'alice'))
    alice.send({ type: 'hello' })
    const mine = new Y.Doc()
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(alice.doc))
    alice.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: room(site.gen()), update: Y.encodeStateAsUpdate(mine), seen: Y.encodeSnapshot(Y.snapshot(alice.doc)) } })
    await site.advance(500)

    release()
    await site.advance(20_000)
    const answers = alice.inbox.filter(message => ['go', 'fail', 'lock', 'unlock'].includes(message.type) && 'opId' in message && message.opId === 'keep-1').map(message => message.type)

    expect(answers.some(type => type === 'unlock' || type === 'fail')).toBe(true)
  })
})

describe('a window closed as unconfirmed rejoining', () => {
  test.each([
    ['with the other window still there', false, false],
    ['after the other window left too and the room was unloaded', true, false],
    ['after the room was unloaded, during its reload', true, true],
  ])('%s gets its hello and its Keep mine answered', async (_, bothLeft, duringLoad) => {
    const site = await createOwnerSite()
    const alice = answersLocks(await site.open('a', 'alice'))
    const bob = answersLocks(await site.open('a', 'bob'))
    await site.advance(1000)
    alice.type('one two three four five')
    await site.advance(500)
    alice.unconfirmed()
    await site.advance(3000)
    bothLeft && bob.close()
    await site.advance(bothLeft ? 30_000 : 1000)
    let release = () => {}
    duringLoad && (site.opening = () => new Promise<void>(resolve => release = resolve))
    const back = answersLocks(await alice.reconnect())
    const bobBack = bothLeft ? answersLocks(await bob.reconnect()) : bob
    back.send({ type: 'hello' })
    bothLeft && bobBack.send({ type: 'hello' })
    await site.advance(500)
    release()
    await site.advance(5000)
    const hellos = [told(back, 'hello').length, bothLeft ? told(bobBack, 'hello').length : 1]
    const mine = new Y.Doc()
    Y.applyUpdate(mine, Y.encodeStateAsUpdate(alice.doc))
    back.send({ type: 'start', opId: 'keep-1', op: { kind: 'keep', room: back.room, update: Y.encodeStateAsUpdate(mine), seen: Y.encodeSnapshot(Y.snapshot(back.doc)) } })
    await site.advance(20_000)
    const answered = back.inbox.some(message => (message.type === 'unlock' || message.type === 'fail') && message.opId === 'keep-1')

    expect([hellos, answered, back.text().includes('five')]).toEqual([[1, 1], true, true])
  })
})
