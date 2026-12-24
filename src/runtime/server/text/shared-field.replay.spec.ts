import { describe, expect, test, vi } from 'vitest'
import { createWorld, LIVE, texts, words } from '../../../../test/utils/shared-field-world'
import { outsideOf } from './records'
import type { Replaced } from './records'
import { statusOf } from './shared-field'

vi.setConfig({ testTimeout: 30_000 })

type World = ReturnType<typeof createWorld>

async function savedBy(world: World, at: number) {
  world.save(at)
  await world.drain(at)
  world.deliver()
  world.refresh(1 - at)
  await world.drain(1 - at)
}

async function rounds(world: World, count: number) {
  for (let round = 0; round < count; round++) {
    world.type(round % 2)
    world.deliver()
    await savedBy(world, round % 2)
    world.publish()
    world.refresh(0)
    world.refresh(1)
    await world.settle()
  }
}

async function twoServersOnADraftAtVersion(version: number) {
  const world = createWorld({ live: { html: '<p>Start</p>', version: 20 } })
  world.start(0)
  world.start(1)
  await world.settle()
  await rounds(world, 16)
  for (let saves = 0; saves < version; saves++) {
    world.type(saves % 2)
    world.deliver()
    await savedBy(world, saves % 2)
  }
  return world
}

test('the replays start from two servers that keep every word through sixteen published rounds and five saves into a draft', async () => {
  const world = await twoServersOnADraftAtVersion(5)
  await world.quiesce()

  expect([world.problems(), world.api.draft?.version, world.api.live.version]).toEqual([[], 5, 36])
})

test('the first-edit race: two servers save into a published text at once, the loser\'s state is refused, so it never writes the published IRI while the winner\'s draft exists, and takes that draft as a save of its own', async () => {
  const world = createWorld()
  world.start(0)
  world.start(1)
  await world.settle()
  world.type(0)
  world.type(1)
  world.save(0)
  world.save(1)

  const refused = [await world.handle(0, 'write state'), await world.handle(1, 'write state')].map(outcome => statusOf(outcome?.error))
  await world.drain(0)
  await world.drain(1)
  await world.quiesce()

  const liveWrites = world.api.requests.filter(({ method, request }) => method === 'PATCH' && request === LIVE).length
  expect([refused, liveWrites, world.servers.map(server => server.outside), world.problems()]).toEqual([[undefined, 412], 1, [0, 0], []])
})

describe('the sequences of CK\'s scaled run on hocus.5, replayed', () => {
  test('the sign-out round: a save refused, merged with the state and the HTML the other server saved, and retried, keeps every word', async () => {
    const world = await twoServersOnADraftAtVersion(5)
    world.type(0)
    world.type(1)
    world.deliver()
    world.save(0)
    await world.drain(0)
    world.type(1)

    world.save(1)
    expect([await world.handle(1, 'write state'), await world.handle(1, 'get state')].map(outcome => statusOf(outcome?.error))).toEqual([412, undefined])
    await world.drain(1)
    await world.quiesce()

    expect(world.problems()).toEqual([])
  })

  test('the restart-Redis round: the setup publishes and edits from outside while one server types, a second loads after, and Redis drops what it had', async () => {
    const world = await twoServersOnADraftAtVersion(3)
    world.reload(0)
    world.reload(1)
    await world.drain(0)
    world.type(0)
    world.type(0, 'start')

    world.publish()
    world.refresh(0)
    await world.drain(0)
    world.outsideAdds()
    await world.drain(1)
    world.type(0)
    world.type(1, 'start')
    world.dropRedis()
    world.type(1)
    world.refresh(1)
    await world.drain(1)
    await world.quiesce()

    expect(world.problems()).toEqual([])
  })

  test('the second-tab round: a server that last knew a published draft and an old state saves, is refused 412, finds the publish as it reads again, and keeps every word', async () => {
    const world = await twoServersOnADraftAtVersion(4)
    world.publish()
    for (let saves = 0; saves < 5; saves++) {
      world.type(0)
      world.deliver(1)
      world.save(0)
      await world.drain(0)
    }
    world.type(1)

    world.save(1)
    expect(statusOf((await world.handle(1, 'write state'))?.error)).toBe(412)
    await world.handle(1, 'get state')
    await world.handle(1, 'get')
    await world.handle(1, 'get state')
    await world.drain(1)
    await world.quiesce()

    expect(world.problems()).toEqual([])
  })
})

describe('a server that saves while another writes the state, then a third that loads', () => {
  test('takes a later change from outside in from the HTML that save stored, and repeats none of its words', async () => {
    const world = createWorld()
    world.start(0)
    world.start(1)
    await world.settle()
    world.type(0)
    world.save(0)
    await world.handle(0, 'write state')
    await world.handle(0, 'write 0a4b7c1e-live')
    world.type(1)
    world.save(1)
    expect(statusOf((await world.handle(1, 'write state'))?.error)).toBe(412)
    await world.handle(1, 'get state')
    await world.handle(1, 'get')
    await world.handle(1, 'get state')
    await world.handle(1, 'write state')
    await world.drain(0)
    world.start(2)
    await world.drain(2)
    world.outsideAdds()
    world.refresh(2)
    await world.drain(2)
    await world.quiesce()

    expect(world.problems()).toEqual([])
  })
})

describe('a server that refreshes between another\'s save making the draft and that server writing the state again', () => {
  test('knows the draft for that save, and repeats none of its words', async () => {
    const world = createWorld()
    world.start(0)
    world.start(1)
    await world.settle()
    world.type(0)
    world.save(0)
    await world.handle(0, 'write state')
    await world.handle(0, 'write 0a4b7c1e-live')
    world.type(1)
    world.refresh(1)
    await world.drain(1)
    await world.quiesce()

    expect(world.problems()).toEqual([])
  })
})

test('a server applying a change from outside first takes in typing still on its way from another server, so it keeps that typing and keeping theirs puts it back', async () => {
  const world = createWorld()
  world.start(0)
  world.start(1)
  await world.settle()
  const typed = world.type(1)!
  world.outsideAdds()

  world.refresh(0)
  await world.drain(0)
  const replaced = outsideOf(world.servers[0]!.records).get('replaced') as Replaced | undefined
  await world.settle()
  world.keep(1)
  await world.settle()
  world.save(0)
  await world.settle()

  expect([words(replaced?.htmls[0]?.html), words(texts.toHtml(world.servers[0]!.doc)), world.problems()]).toEqual([[typed], [typed], []])
})

test('an API removal published before the server reads it is applied as a change from outside, and the removed word does not come back', async () => {
  const world = createWorld()
  world.start(0)
  world.start(1)
  await world.settle()
  const removed = world.type(0)!
  world.deliver()
  world.save(0)
  await world.settle()
  world.type(1, 'start')

  world.outsideRemoves(0)
  world.publish()
  await world.quiesce()

  expect([world.problems(), world.servers.map(server => words(texts.toHtml(server.doc)).includes(removed)), words(world.api.live.html).includes(removed)]).toEqual([[], [false, false], false])
})

test('words that existed only in a permanently deleted draft never return, also once every server unloads and opens the text cold', async () => {
  const world = createWorld()
  world.start(0)
  world.start(1)
  await world.settle()
  world.type(0)
  world.deliver()
  world.save(0)
  await world.settle()
  world.type(1)
  world.deliver()
  world.save(1)
  await world.settle()

  world.deleteDraft()
  world.type(0)
  await world.cold()
  await world.quiesce()

  expect([world.problems(), world.api.live.html]).toEqual([[], '<p>Start</p>'])
})
