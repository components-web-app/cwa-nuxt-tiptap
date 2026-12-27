import { describe, expect, test } from 'vitest'
import { createFakeRedis } from '../../../../test/utils/fake-redis'
import type { Row } from '../text/state-row'
import { COMPACT_BYTES, compactOnLoad, markForCompaction } from './compaction'

const KEY = 'example.com:compact:/c/1#html'
const big = new Uint8Array(COMPACT_BYTES + 1)
const fenced = { iri: '/s/1', version: 4, lineage: 'l-old' } as Row
const seedOf = (html: string | null) => new TextEncoder().encode(`seed ${html}`)

function world({ marked = true, y = big, reads = (_y: Uint8Array): string | null => '<p>Saved</p>', write = async (): Promise<Row | undefined> => ({ iri: '/s/1', version: 5, lineage: 'l-new' } as Row), reread = async (): Promise<Row | undefined> => fenced } = {}) {
  const redis = createFakeRedis().client('server-a')
  const writes: { y: string, gen: number, lineage: string }[] = []
  const run = async () => {
    marked && await markForCompaction({ redis, key: KEY, y: big })
    return compactOnLoad({ redis, key: KEY, history: { y, gen: 2 }, fenced, seed: () => seedOf('<p>Saved</p>'), html: reads, newLineage: () => 'l-new', write: async (seeded, gen, lineage) => {
      writes.push({ y: new TextDecoder().decode(seeded), gen, lineage })
      return write()
    }, reread })
  }
  return { redis, writes, run }
}

describe('compaction on load', () => {
  test('rebuilds a marked history over 1 MB from its HTML, as the next generation of a new lineage, and takes the mark', async () => {
    const { redis, writes, run } = world()
    const made = await run()

    expect([made !== 'failed' && made && { ...made, y: new TextDecoder().decode(made.y) }, writes, await redis.get(KEY)]).toEqual([{ y: 'seed <p>Saved</p>', gen: 3, lineage: 'l-new', row: { iri: '/s/1', version: 5, lineage: 'l-new' } }, [{ y: 'seed <p>Saved</p>', gen: 3, lineage: 'l-new' }], null])
  })

  test('leaves an unmarked history as it is, so a takeover while people are on the text never compacts', async () => {
    const { writes, run } = world({ marked: false })

    expect([await run(), writes]).toEqual([undefined, []])
  })

  test('leaves a history of 1 MB or less as it is', async () => {
    const { writes, run } = world({ y: new Uint8Array(COMPACT_BYTES) })

    expect([await run(), writes]).toEqual([undefined, []])
  })

  test('marks only a history over 1 MB', async () => {
    const redis = createFakeRedis().client('server-a')
    await markForCompaction({ redis, key: KEY, y: new Uint8Array(COMPACT_BYTES) })
    const small = await redis.get(KEY)
    await markForCompaction({ redis, key: KEY, y: big })

    expect([small, await redis.get(KEY)]).toEqual([null, expect.any(String)])
  })

  test('leaves a history whose seed would read as other HTML as it is', async () => {
    const { writes, run } = world({ reads: y => (new TextDecoder().decode(y).startsWith('seed') ? '<p>Seeded</p>' : '<p>Saved</p>') })

    expect([await run(), writes]).toEqual([undefined, []])
  })

  test('a write with no answer that landed counts as compacted', async () => {
    const landed = { iri: '/s/1', version: 5, lineage: 'l-new' } as Row
    const { run } = world({ write: async () => undefined, reread: async () => landed })
    const made = await run()

    expect(made !== 'failed' && made && [made.gen, made.row]).toEqual([3, landed])
  })

  test('a write that failed with the row still as fenced loads the history as it is', async () => {
    const { run } = world({ write: async () => undefined })

    expect(await run()).toBeUndefined()
  })

  test('a write that failed with the row changed by another fails the load, never opening the old generation', async () => {
    const { run } = world({ write: async () => undefined, reread: async () => ({ iri: '/s/1', version: 6, lineage: 'l-other' } as Row) })

    expect(await run()).toBe('failed')
  })
})
