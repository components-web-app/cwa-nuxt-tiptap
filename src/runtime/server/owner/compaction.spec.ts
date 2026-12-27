import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import type { TextRoom } from './core'
import { COMPACT_BYTES, compact } from './compaction'

const KEY = 'example.com:compacting:/c/1#html'
const texts = { toHtml: () => '<p>Saved</p>', hash: (html: string | null) => `#${html}`, replace: () => {}, seed: (html: string | null) => new TextEncoder().encode(`seed ${html}`) }

function roomOf(bytes: number): TextRoom {
  const doc = new Y.Doc()
  return { text: { site: 'example.com', iri: '/c/1', field: 'html' }, name: 'r@2', gen: 2, lineage: 'l-old', doc, target: { iri: '/c/1', draft: false, publishable: true, version: 3, html: '<p>Saved</p>', row: undefined }, saved: { y: new Uint8Array(bytes), snapshot: Y.snapshot(doc), html: '<p>Saved</p>' } }
}

function world(bytes: number, write: (y: Uint8Array, gen: number, lineage: string) => Promise<boolean> = async () => true) {
  const redis = createFakeRedis().client('server-a')
  const writes: { y: string, gen: number, lineage: string, held: string | null }[] = []
  const run = () => compact({ redis, key: KEY, server: 'server-a', room: roomOf(bytes), texts, newLineage: () => 'l-new', write: async (y, gen, lineage) => {
    writes.push({ y: new TextDecoder().decode(y), gen, lineage, held: await redis.get(KEY) })
    return write(y, gen, lineage)
  } })
  return { redis, writes, run }
}

describe('compaction', () => {
  test('rebuilds a history over 1 MB from its saved HTML, as the next generation of a new lineage, while holding the key that holds joins back', async () => {
    const { redis, writes, run } = world(COMPACT_BYTES + 1)

    expect([await run(), writes.map(({ y, gen, lineage, held }) => [y, gen, lineage, !!held]), await redis.get(KEY)]).toEqual([true, [['seed <p>Saved</p>', 3, 'l-new', true]], null])
  })

  test('leaves a history of 1 MB or less as it is', async () => {
    const { writes, run } = world(COMPACT_BYTES)

    expect([await run(), writes]).toEqual([false, []])
  })

  test('never runs while another server holds the key', async () => {
    const { redis, writes, run } = world(COMPACT_BYTES + 1)
    await redis.set(KEY, 'server-b', 'PX', 5000)

    expect([await run(), writes, await redis.get(KEY)]).toEqual([false, [], 'server-b'])
  })

  test('lets the key go when the write fails, so joins aren\'t held back', async () => {
    const { redis, run } = world(COMPACT_BYTES + 1, async () => false)

    expect([await run(), await redis.get(KEY)]).toEqual([false, null])
  })

  test('lets the key go when the write throws', async () => {
    const { redis, run } = world(COMPACT_BYTES + 1, async () => {
      throw new Error('down')
    })

    await expect(run()).rejects.toThrow('down')
    expect(await redis.get(KEY)).toBeNull()
  })
})
