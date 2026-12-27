import { describe, expect, test } from 'vitest'
import { createLoneRedis } from '../linking/lone-redis'
import type { Redis } from './ports'
import { namesOf } from './names'
import { keyedServers, presentGens, rememberedGen } from './present'

const PREFIX = 'site:here:/c/1#html:'

describe('the servers whose presence key names windows on a text', () => {
  test('are every one found across each page of the scan, once each, and none whose key names no window', async () => {
    const pages: Record<string, [string, string[]]> = { 0: ['7', [`${PREFIX}a`, `${PREFIX}b`]], 7: ['0', [`${PREFIX}a`, `${PREFIX}c`]] }
    const values: Record<string, string> = { [`${PREFIX}a`]: '{"a1":"r"}', [`${PREFIX}b`]: '{}', [`${PREFIX}c`]: '{"c1":"r"}' }
    const redis = { scan: async (cursor: string) => pages[cursor]!, get: async (key: string) => values[key] ?? null } as unknown as Redis

    expect(await keyedServers(redis, PREFIX)).toEqual(['a', 'c'])
  })

  test('are only the text\'s own, its name\'s glob characters taken as they are', async () => {
    const { redis } = createLoneRedis()
    const prefix = 'site:here:/c/1*?#html:'
    await redis.set(`${prefix}a`, '{"a1":"r"}')
    await redis.set('site:here:/c/12x#html:b', '{"b1":"r"}')

    expect(await keyedServers(redis, prefix)).toEqual(['a'])
  })
})

describe('the gens a text\'s servers know', () => {
  const room = (gen: number) => `site/c/1#html@${gen}`

  test('of its windows are the gens of each room a presence key names, below 2^31', async () => {
    const { redis } = createLoneRedis()
    await redis.set(`${PREFIX}a`, JSON.stringify({ a1: room(2), a2: room(7) }))
    await redis.set(`${PREFIX}b`, JSON.stringify({ b1: room(2 ** 31), b2: 'not a room', b3: 4 }))
    await redis.set(`${PREFIX}c`, '{"c1":')
    await redis.set(`${PREFIX}d`, 'null')

    expect((await presentGens(redis, PREFIX)).sort()).toEqual([2, 7])
  })

  test('remembered for its room are the one Redis holds below 2^31, else none', async () => {
    const { redis } = createLoneRedis()
    const text = { site: 'site', iri: '/c/1', field: 'html' }
    const none = await rememberedGen(redis, text)
    await redis.set(namesOf(text).gen, '6')
    const six = await rememberedGen(redis, text)
    await redis.set(namesOf(text).gen, String(2 ** 31))
    const capped = await rememberedGen(redis, text)
    await redis.set(namesOf(text).gen, '1.5')

    expect([none, six, capped, await rememberedGen(redis, text)]).toEqual([-1, 6, -1, -1])
  })
})
