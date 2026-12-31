import { describe, expect, test } from 'vitest'
import { createOwnerSite, rowFor } from '../../../../test/utils/owner-site'

describe('a term counter behind the rows\' terms', () => {
  test('an owner taking a text again on a server whose relay still holds it, from Redis\'s counter below the rows\' terms, loads it', async () => {
    const logs: string[] = []
    const site = await createOwnerSite({ state: rowFor(['Start'], { term: 7 }), hooks: server => ({ log: event => logs.push(`${server} ${event}`) }) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    await site.owner('a')!.release()
    await site.advance(6000)
    alice.type('again')
    await site.advance(10_000)

    expect([site.owners(), logs.filter(line => line === 'a load failed').length, site.stored()]).toEqual([['a'], 0, '<p>Start again</p>'])
  })
})
