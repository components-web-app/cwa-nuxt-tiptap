import { describe, expect, test } from 'vitest'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import { createLoneRedis } from '../linking/lone-redis'
import type { Redis } from '../owner/ports'
import { AUTHORS_MS, createAuthors } from './authors'

const KEY = 'site.test:authors:/_api/component/html_contents/1#html:0'
const ANN = '/_api/_/users/ann'
const BEN = '/_api/_/users/ben'

function linked() {
  const fake = createFakeRedis()
  return { redis: fake.client('a') as unknown as Redis, advance: (ms: number) => fake.time.advance(ms) }
}

function lone() {
  let now = 0
  return { redis: createLoneRedis(() => now).redis, advance: (ms: number) => void (now += ms) }
}

describe.each([['a linked Redis', linked], ['a lone server\'s Redis', lone]])('the owners of a text\'s editor IDs, in %s', (_, made) => {
  test('a claim takes IDs nobody owns for its user, and a second claim by the same user still passes', async () => {
    const { redis } = made()
    const authors = createAuthors({ redis, key: KEY })

    const claimed = [await authors.claim([11, 12], ANN), await authors.claim([11, 12, 13], ANN)]

    expect([claimed, await authors.owner(11), await authors.owner(13), await authors.owner(14)]).toEqual([[true, true], ANN, ANN, null])
  })

  test('a claim naming an ID another user owns is refused, and that ID stays theirs', async () => {
    const { redis } = made()
    const authors = createAuthors({ redis, key: KEY })
    await authors.claim([11], ANN)

    expect([await authors.claim([21, 11], BEN), await authors.owner(11), await authors.owner(21)]).toEqual([false, ANN, BEN])
  })

  test('each text\'s history keeps its own owners', async () => {
    const { redis } = made()
    await createAuthors({ redis, key: KEY }).claim([11], ANN)

    expect([await createAuthors({ redis, key: `${KEY}x` }).claim([11], BEN), await createAuthors({ redis, key: `${KEY}x` }).owner(11)]).toEqual([true, BEN])
  })

  test('a seed sets the owners it is given over any claimed, and entries reads back the owners of the IDs asked, leaving out those nobody owns', async () => {
    const { redis } = made()
    const authors = createAuthors({ redis, key: KEY })
    await authors.claim([11, 12], BEN)

    await authors.seed([[11, ANN], [31, BEN]])

    expect([await authors.entries([11, 12, 31, 99]), await authors.entries([])]).toEqual([[[11, ANN], [12, BEN], [31, BEN]], []])
  })

  test('the owners last a week past the last claim or seed, and are then forgotten', async () => {
    const { redis, advance } = made()
    const claimed = createAuthors({ redis, key: KEY })
    const seeded = createAuthors({ redis, key: `${KEY}x` })
    await claimed.claim([11], ANN)
    await seeded.seed([[11, BEN]])
    advance(AUTHORS_MS - 1)
    await claimed.claim([12], ANN)
    await seeded.seed([[12, BEN]])
    advance(AUTHORS_MS - 1)
    const kept = [await claimed.owner(11), await seeded.owner(11)]
    advance(1)

    expect([kept, await claimed.owner(11), await seeded.owner(12)]).toEqual([[ANN, BEN], null, null])
  })

  test('a claim names the IDs it newly took, or nothing when one is another user\'s', async () => {
    const { redis } = made()
    const authors = createAuthors({ redis, key: KEY })
    await authors.claim([11], ANN)
    await authors.claim([12], BEN)

    expect([await authors.take([11, 13], ANN), await authors.take([12, 14], ANN)]).toEqual([[13], undefined])
  })

  test('an ID is forgotten only from the user named', async () => {
    const { redis } = made()
    const authors = createAuthors({ redis, key: KEY })
    await authors.claim([11], ANN)
    await authors.forget(11, BEN)
    const kept = await authors.owner(11)
    await authors.forget(11, ANN)

    expect([kept, await authors.owner(11)]).toEqual([ANN, null])
  })

  test('reading the owners for a save keeps them a week past that read', async () => {
    const { redis, advance } = made()
    const authors = createAuthors({ redis, key: KEY })
    await authors.claim([11], ANN)
    advance(AUTHORS_MS - 1)
    await authors.entries([11])
    advance(AUTHORS_MS - 1)

    expect(await authors.owner(11)).toBe(ANN)
  })

  test('a claim of nothing, or a seed of nothing, changes nothing', async () => {
    const { redis } = made()
    const authors = createAuthors({ redis, key: KEY })

    expect([await authors.claim([], ANN), await authors.seed([]), await authors.entries([11])]).toEqual([true, undefined, []])
  })
})
