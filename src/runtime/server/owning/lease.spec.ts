import { describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { decodeMessage } from '../../co-editing/protocol'
import { encodeStateBlob } from '../text/state-blob'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { OwnerSite } from '../../../../test/utils/owner-site'

const TEXT = `${LIVE}#html`
const LEASE = `${SITE}:owner:${TEXT}`

function spy(site: OwnerSite) {
  const heard: unknown[] = []
  const client = site.redis.client('test:spy')
  client.on('message', (_channel, message) => heard.push(decodeMessage('op', message)))
  client.subscribe(`${SITE}:op:${TEXT}`)
  return heard as { type: string, [key: string]: unknown }[]
}

function rowOf(text: string, epoch: number, term: number) {
  const doc = new Y.Doc()
  doc.getXmlFragment('default').insert(0, [new Y.XmlElement('paragraph')])
  ;(doc.getXmlFragment('default').get(0) as Y.XmlElement).insert(0, [new Y.XmlText(text)])
  return { state: encodeStateBlob({ y: Y.encodeStateAsUpdate(doc), epoch, term }), htmlHash: 'h', version: 3 }
}

describe('the lease', () => {
  test('a server with a connection takes a free lease, and only one server wins', async () => {
    const site = await createOwnerSite()
    const heard = spy(site)
    await site.redis.client('test').set(LEASE, 'gone:1', 'PX', 3000)
    await Promise.all([site.open('a'), site.open('b')])
    await site.advance(3000)
    site.server('a').owning.own(site.text)
    site.server('b').owning.own(site.text)
    await site.advance(500)

    expect([site.owners().length, (await site.lease())?.split(':')[0], heard.filter(({ type }) => type === 'owner').length]).toEqual([1, site.owners()[0], 1])
  })

  test('a server with an op to run takes a free lease with no windows open', async () => {
    const site = await createOwnerSite()
    await site.request('a')
    await site.advance(1000)

    expect([site.owners(), site.server('a').rooms.docs.size]).toEqual([['a'], 1])
  })

  test('the owner renews the lease every 5 s while it still holds the value', async () => {
    const site = await createOwnerSite()
    await site.open('a')
    await site.advance(1000)
    const value = await site.lease()
    const left: number[] = []
    for (let at = 0; at < 6; at++) {
      await site.advance(5000)
      left.push(await site.redis.client('test').pttl(LEASE))
    }

    expect([await site.lease(), left.every(ms => ms > 10_000)]).toEqual([value, true])
  })

  test('a renewal fails once another server holds the lease, and never takes it back', async () => {
    const site = await createOwnerSite()
    await site.open('a')
    await site.advance(1000)
    await site.redis.client('test').set(LEASE, 'b:99', 'PX', 60_000)
    await site.advance(5000)

    expect([site.owners(), await site.lease()]).toEqual([[], 'b:99'])
  })

  test('after a Redis restart, a renewal never takes the lease from a new owner', async () => {
    const site = await createOwnerSite()
    await site.open('a')
    await site.advance(1000)
    await site.open('b')
    site.redis.restart()
    await site.advance(10_000)

    expect([site.owners(), (await site.lease())?.split(':')[0]]).toEqual([['b'], 'b'])
  })

  test('an owner whose last renewal is over 10 s old sends and writes nothing', async () => {
    const site = await createOwnerSite()
    const heard = spy(site)
    await site.open('a')
    const window = await site.open('b')
    await site.advance(1000)
    site.fault(({ request }) => request.method === 'PATCH', { delay: 11_000 })
    window.type('early')
    await site.advance(600)
    site.clock.pause('a')
    heard.length = 0
    await site.advance(11_000)
    const calls = site.writes().length
    window.type('late')
    window.close()
    await site.advance(10)

    expect([site.writes().length - calls, heard.filter(({ type }) => type !== 'here' && type !== 'left' && type !== 'typed')]).toEqual([0, []])
  })

  test('an owner standing down fails every queued op at once', async () => {
    const stoodDown = vi.fn()
    const site = await createOwnerSite({ hooks: () => ({ stoodDown }) })
    await site.open('a')
    await site.advance(1000)
    site.redis.down = true
    await site.advance(8999)
    const before = stoodDown.mock.calls.length
    await site.advance(1)

    expect([before, stoodDown.mock.calls.length]).toEqual([0, 1])
  })

  test('every relay with a connection takes an expired lease within 5 s', async () => {
    const site = await createOwnerSite()
    await site.open('a')
    await site.advance(1000)
    await site.open('b')
    await site.crash('a')
    await site.advance(15_000 + 5000)

    expect(site.owners()).toEqual(['b'])
  })

  test('the term is above every row\'s term, even after Redis lost its counter', async () => {
    const site = await createOwnerSite({ state: rowOf('Start', 0, 7) })
    await site.open('a')
    await site.advance(1000)

    expect([site.owner('a')?.term, site.storedState()?.term]).toEqual([8, 8])
  })

  test('the lease, the term and the presence keys are named per site', async () => {
    const site = await createOwnerSite()
    await site.open('a')
    await site.advance(1000)
    const redis = site.redis.client('test')

    expect([await redis.get(LEASE), await redis.get(`${SITE}:term:${TEXT}`), await redis.get(`${SITE}:here:${TEXT}:a`) !== null, await redis.get(`other.site:owner:${TEXT}`)]).toEqual(['a:1', '1', true, null])
  })

  test('a relay\'s presence key lives while it holds a connection, and lapses 10 s after', async () => {
    const site = await createOwnerSite()
    await site.open('a')
    const window = await site.open('b')
    const here = () => site.redis.client('test').get(`${SITE}:here:${TEXT}:b`)
    await site.advance(30_000)
    const held = await here()
    window.close()
    await site.advance(9_999)
    const late = await here()
    await site.advance(1)

    expect([held !== null, late !== null, await here()]).toEqual([true, true, null])
  })

  test('the owner keeps a direct connection to each room while it owns the text', async () => {
    const site = await createOwnerSite()
    const window = await site.open('a')
    await site.open('b')
    await site.advance(1000)
    window.close()
    await site.advance(60_000)

    expect([site.server('a').rooms.direct, site.owners()]).toEqual([{ opened: [`${SITE}${LIVE}#html@0`], disconnected: [] }, ['a']])
  })

  test('with no open connection or request anywhere, the owner releases the lease', async () => {
    const site = await createOwnerSite()
    const window = await site.open('a')
    await site.advance(1000)
    window.close()
    await site.advance(20_000)

    expect([await site.lease(), site.owners()]).toEqual([null, []])
  })

  test('on taking the lease, the owner broadcasts owner(term)', async () => {
    const site = await createOwnerSite()
    const heard = spy(site)
    await site.open('a')
    await site.advance(1000)

    expect(heard.filter(({ type }) => type === 'owner')).toEqual([{ type: 'owner', term: 1, server: 'a' }])
  })

  test('presence renewals carry each room\'s epoch, and a stale one is answered moved', async () => {
    const moved = vi.fn()
    const site = await createOwnerSite({ state: rowOf('Start', 2, 1), relayHooks: () => ({ moved }) })
    await site.open('a')
    await site.advance(1000)
    const heard = spy(site)
    const stale = await site.open('b', 'bob', { epoch: 1 })
    await site.advance(5000)

    expect(heard.find(({ type, server }) => type === 'here' && server === 'b')?.conns).toEqual({ [stale.id]: stale.room })
    expect(moved).toHaveBeenCalledWith([stale.id], 2)
  })
})
