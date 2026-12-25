import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { encodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE, typeInto } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'

const STATES = '/_/collaboration_states'

function yOf(...words: string[]) {
  const doc = new Y.Doc()
  words.forEach(word => typeInto(doc, word))
  return Y.encodeStateAsUpdate(doc)
}

const row = (term: number, words = ['Start'], epoch = 0) => ({ state: encodeStateBlob({ y: yOf(...words), epoch, term }), htmlHash: 'h', version: 3 })
const isState = ({ url }: Call) => url.includes(STATES)

function stateCalls(site: OwnerSite) {
  return site.calls.filter(isState).map(call => ({ method: call.request.method, ifMatch: call.request.headers['if-match'], body: call.request.body as Record<string, unknown> | undefined, status: call.response?.status }))
}

describe('the fence', () => {
  test('taking ownership reads each row, then writes the term with If-Match on it', async () => {
    const site = await createOwnerSite({ state: row(4) })
    await site.open('a')
    await site.advance(1000)

    expect(stateCalls(site).map(({ method, ifMatch }) => [method, ifMatch])).toEqual([['GET', undefined], ['PATCH', '"3"']])
    expect([site.storedState()?.term, site.api.state?.version]).toEqual([5, 4])
  })

  test('the fence keeps the draft a live version\'s room is edited beside', async () => {
    const site = await createOwnerSite({ state: { ...row(4), state: encodeStateBlob({ y: yOf('Start'), epoch: 2, term: 4, beside: '/_api/elsewhere' }) } })
    await site.open('a')
    await site.advance(1000)

    expect([site.storedState()?.term, site.storedState()?.beside]).toEqual([5, '/_api/elsewhere'])
  })

  test('the fence, GETs, load rule and re-reads go through the proxy with an open connection\'s cookie', async () => {
    const site = await createOwnerSite({ state: row(1) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    const bob = await site.open('b', 'bob')
    alice.close()
    await site.advance(1000)
    const from = site.calls.length
    site.api.conflicts = 1
    bob.type('more')
    await site.advance(3000)
    const after = site.calls.slice(from)

    expect([site.owners(), after.map(({ request }) => request.method), after.every(({ request, server }) => request.headers.cookie === 'bob' && server === 'b')]).toEqual([['a'], ['PATCH', 'GET', 'GET', 'PATCH'], true])
  })

  test('the owner\'s own reads prefer a cookie on its own server', async () => {
    const site = await createOwnerSite({ state: row(1) })
    await site.redis.client('test').set(`example.com:owner:${LIVE}#html`, 'gone:1', 'PX', 3000)
    const bob = await site.open('b', 'bob')
    await site.open('a', 'alice')
    await site.advance(3000)
    site.server('a').owning.own(site.text)
    await site.advance(4000)
    const load = site.calls.length
    site.api.conflicts = 1
    bob.type('more')
    await site.advance(3000)
    const reads = [...site.calls.slice(0, load), ...site.calls.slice(load).filter(({ request }) => request.method === 'GET')]

    expect([site.owners(), reads.length > 4, reads.every(({ request, server }) => server === 'a' && request.headers.cookie === 'alice')]).toEqual([['a'], true, true])
  })

  test('a socketless admin\'s open start request counts as an open connection', async () => {
    const site = await createOwnerSite()
    const request = await site.request('a', 'admin')
    await site.advance(30_000)

    expect([site.owners(), site.calls.every(({ request: sent }) => sent.headers.cookie === 'admin'), site.calls.length > 0]).toEqual([['a'], true, true])

    request.close()
    await site.advance(20_000)

    expect([site.owners(), await site.lease()]).toEqual([[], null])
  })

  test('the fence write sends no forVersion, so an unseen outside write stays visible', async () => {
    const outside = vi.fn()
    const site = await createOwnerSite({ state: { ...row(1), forVersion: 1 }, hooks: () => ({ outside }) })
    site.api.live = { html: '<p>Changed outside</p>', version: 2 }
    await site.open('a')
    await site.advance(1000)

    expect([stateCalls(site).find(({ method }) => method === 'PATCH')?.body, site.api.state?.forVersion, outside.mock.calls]).toEqual([{ state: expect.any(String), htmlHash: 'h' }, 1, [[LIVE]]])
  })

  test('a fence refused by a newer row re-reads and tries again while the row\'s term is lower', async () => {
    const site = await createOwnerSite({ state: row(1) })
    site.fault(call => isState(call) && call.request.method === 'PATCH', (call) => {
      site.api.state = { ...row(1, ['Newer']), version: 7 }
      return { status: 412, headers: {}, body: { detail: 'stale', call: call.url } }
    })
    await site.open('a')
    await site.advance(1000)

    expect(stateCalls(site).map(({ method, ifMatch, status }) => [method, ifMatch, status])).toEqual([['GET', undefined, 200], ['PATCH', '"3"', 412], ['GET', undefined, 200], ['PATCH', '"7"', 200]])
    expect([site.owners(), site.storedState()?.term]).toEqual([['a'], 2])
  })

  test('a fence that finds a higher term stops, and the server owns nothing', async () => {
    const site = await createOwnerSite({ state: row(1) })
    site.fault(call => isState(call) && call.request.method === 'PATCH', () => {
      site.api.state = { ...row(99), version: 7 }
      return { status: 412, headers: {}, body: {} }
    })
    await site.open('a')
    await site.advance(1000)

    expect([site.owners(), site.owner('a'), site.storedState()?.term, stateCalls(site).filter(({ method }) => method === 'PATCH').length]).toEqual([[], undefined, 99, 1])
  })

  test('a paused old owner\'s late fence fails If-Match and never lowers the term', async () => {
    const site = await createOwnerSite({ state: row(1) })
    site.fault(call => isState(call) && call.request.method === 'GET' && call.server === 'a', { delay: 20_000 })
    await site.open('a')
    site.clock.pause('a')
    await site.open('b')
    await site.advance(20_000)
    await site.clock.resume('a')
    await site.advance(1000)
    const writes = site.writes().filter(({ response }) => response && response.status < 300)

    expect([site.owners(), site.storedState()?.term, writes.map(({ server }) => server)]).toEqual([['b'], 2, ['b']])
  })

  test('every write after the fence uses If-Match on the row version the owner holds (I8)', async () => {
    const site = await createOwnerSite({ state: row(1) })
    const window = await site.open('a')
    await site.advance(1000)
    const writes: [string | undefined, number][] = []
    site.fault(() => true, (call) => {
      call.request.method !== 'GET' && writes.push([call.request.headers['if-match'], isState(call) ? site.api.state!.version : site.api.live.version])
      return undefined
    }, 1000)
    for (const word of ['one', 'two', 'three']) {
      window.type(word)
      await site.advance(3000)
    }
    window.erase(6)
    await site.advance(3000)
    window.type('x')
    window.erase(2)
    await site.advance(3000)

    expect([writes.length, writes.every(([ifMatch, version]) => ifMatch === `"${version}"`)]).toEqual([5, true])
  })

  test('a version with no row is built from its HTML, and its row is created', async () => {
    const site = await createOwnerSite({ live: { html: '<p>From the HTML</p>', version: 2 } })
    const window = await site.open('a')
    await site.advance(1000)

    expect([stateCalls(site).map(({ method }) => method), site.api.state?.forVersion, site.storedState()?.epoch, window.html(), site.projected()]).toEqual([['GET', 'POST'], 2, 0, '<p>From the HTML</p>', '<p>From the HTML</p>'])
  })

  test.each([500, 409, 412])('a lost row create (%i) re-reads and serves the winner\'s y', async (status) => {
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 } })
    site.fault(call => isState(call) && call.request.method === 'POST', () => {
      site.api.state = { ...row(0, ['Winner']), forVersion: 1 }
      return { status, headers: {}, body: {} }
    })
    const window = await site.open('a')
    await site.advance(1000)

    expect([window.html(), site.owners()]).toEqual(['<p>Winner</p>', ['a']])
  })

  test('a 500 creating the row, with none stored after it, fails the load', async () => {
    const site = await createOwnerSite()
    site.fault(call => isState(call) && call.request.method === 'POST', 500)
    await site.open('a')
    await site.advance(1000)

    expect([site.owners(), site.owner('a'), await site.lease()]).toEqual([[], undefined, null])
  })
})
