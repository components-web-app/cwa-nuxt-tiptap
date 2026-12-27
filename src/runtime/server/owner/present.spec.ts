import { describe, expect, test } from 'vitest'
import { createLoneRedis } from '../linking/lone-redis'
import type { Redis } from './ports'
import { keyedServers } from './present'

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
