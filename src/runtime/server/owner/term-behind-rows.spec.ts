import { describe, expect, test } from 'vitest'
import { createOwnerSite, rowFor } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'
import { namesOf } from './names'

async function behind(servers = ['a']) {
  const logs: string[] = []
  const site = await createOwnerSite({ state: rowFor(['Start'], { term: 7 }), hooks: server => ({ log: event => logs.push(`${server} ${event}`) }) })
  const windows = []
  for (const server of servers) {
    windows.push(await site.open(server, `${server}-person`))
    await site.advance(1000)
  }
  return { site, logs, windows }
}

const counter = async (site: OwnerSite) => Number(await site.redis.client('test').get(namesOf(site.text).term))
const turnedBack = (logs: string[], server: string) => logs.filter(line => line === `${server} load failed` || line === `${server} stand-down`).length

describe('a term counter behind the rows\' terms', () => {
  test('an owner taking a text again on a server whose relay still holds it, from Redis\'s counter below the rows\' terms, loads it, saves the next typing and is turned back at most once', async () => {
    const { site, logs, windows: [alice] } = await behind()
    await site.owner('a')!.release()
    await site.advance(6000)
    alice!.type('again')
    await site.advance(10_000)

    expect([site.owners(), turnedBack(logs, 'a') <= 1, site.stored()]).toEqual([['a'], true, '<p>Start again</p>'])
  })

  test('an owner a relay turns back for its term takes the text again at once, above the term the relay heard, and raises Redis\'s counter to it', async () => {
    const { site, logs } = await behind()
    await site.owner('a')!.release()
    const from = logs.length
    for (let waited = 0; waited < 6000 && !logs.slice(from).includes('a lease'); waited += 100) {
      await site.advance(100)
    }
    await site.advance(1000)

    expect([logs.slice(from).includes('a loaded'), (site.owner('a')?.term ?? 0) > 8, await counter(site) >= 9]).toEqual([true, true, true])
  })

  test('a server taking over a text whose relay heard a raised term, after Redis lost its counter, loads it and saves the next typing', async () => {
    const { site, logs, windows: [alice, bob] } = await behind(['a', 'b'])
    alice!.type('before')
    await site.advance(10_000)
    await site.redis.client('test').del(namesOf(site.text).term)
    await site.crash('a')
    await site.advance(15_000 + 5000)
    bob!.type('after')
    await site.advance(10_000)

    expect([site.owners(), turnedBack(logs, 'b') <= 1, site.stored()]).toEqual([['b'], true, '<p>Start before after</p>'])
  })
})
