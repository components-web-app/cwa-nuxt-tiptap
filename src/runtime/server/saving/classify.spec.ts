import { describe, expect, test, vi } from 'vitest'
import { encodeStateBlob } from '../text/state-blob'
import { decodeMessage } from '../../co-editing/protocol'
import { answersLocks } from '../../../../test/utils/owner-ops'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'

const isState = ({ url }: Call) => url.includes('/_/collaboration_states')
const component = (call: Call) => !isState(call) && call.request.method === 'PATCH'
const shape = ({ url, request }: Call) => `${request.method} ${url.includes('/_/collaboration_states') ? 'row' : 'component'}`

function heardOn(site: OwnerSite) {
  const heard: { type: string }[] = []
  const client = site.redis.client('test:op')
  client.on('message', (_channel, message) => heard.push(decodeMessage('op', message)!))
  client.subscribe(`${SITE}:op:${LIVE}#html`)
  return heard
}

async function ready(options: Parameters<typeof createOwnerSite>[0] = {}) {
  const site = await createOwnerSite(options)
  const alice = await site.open('a', 'alice')
  await site.advance(1000)
  const bob = await site.open('b', 'bob')
  await site.advance(1000)
  return { site, alice, bob }
}

describe('classifying a 412', () => {
  test('a 412 is classified only after re-reading the row and the component', async () => {
    const { site, alice } = await ready()
    const from = site.calls.length
    site.api.conflicts = 1
    alice.type('one')
    await site.advance(3000)

    expect(site.calls.slice(from).map(shape)).toEqual(['PATCH component', 'GET row', 'GET component', 'PATCH component'])
  })

  test('a row with a higher term stops the owner and fails its ops', async () => {
    const stoodDown = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ stoodDown }) })
    const from = site.writes().length
    site.fault(component, () => {
      site.api.state = { ...site.api.state!, state: encodeStateBlob({ y: new Uint8Array([0, 0]), epoch: 0, term: 99 }), version: site.api.state!.version + 1 }
      return { status: 412, headers: {}, body: {} }
    })
    alice.type('one')
    await site.advance(3000)

    expect([site.owners(), stoodDown.mock.calls.length, site.writes().length - from]).toEqual([[], 1, 1])
  })

  test('our term with a hash we sent is our own late write, adopted as saved', async () => {
    const { site, alice } = await ready()
    const heard = heardOn(site)
    const from = site.writes().length
    site.fault(component, 'lost')
    alice.type('one')
    await site.advance(25_000)

    expect([site.writes().length - from, site.stored(), heard.filter(({ type }) => type === 'saved').length, site.owner('a')!.version(LIVE)!.row!.version]).toEqual([1, '<p>Start one</p>', 1, site.api.state!.version])
  })

  test('our own late write never starts an outside op nor names us as outsider', async () => {
    const outside = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ outside }) })
    site.fault(component, { delay: 20_000, landsAt: 25_000 })
    site.fault(component, { delay: 10_000 })
    alice.type('one')
    await site.advance(60_000)

    expect([outside.mock.calls, site.stored(), site.writes().filter(component).length]).toEqual([[], '<p>Start one</p>', 2])
  })

  test('a 412 on the live version while a draft exists runs a moved op', async () => {
    const moved = vi.fn()
    const outside = vi.fn()
    const { site, alice } = await ready({ publishable: true, hooks: () => ({ moved, outside }) })
    answersLocks(alice)
    site.api.draft = { iri: `${LIVE}-draft-1`, html: '<p>Start</p>', version: 1 }
    alice.type('one')
    await site.advance(3000)

    expect([moved.mock.calls, outside.mock.calls, site.api.draft?.html]).toEqual([[[LIVE]], [], '<p>Start</p>'])
  })

  test('a component newer than our record runs an outside op', async () => {
    const outside = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ outside }) })
    site.api.live = { html: '<p>Changed outside</p>', version: 2 }
    alice.type('one')
    await site.advance(3000)

    expect([outside.mock.calls, site.stored()]).toEqual([[[LIVE]], '<p>Changed outside</p>'])
  })

  test('an outside write after our last save is never taken for our own late write', async () => {
    const outside = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ outside }) })
    alice.type('one')
    await site.advance(3000)
    site.api.live = { html: '<p>Changed outside</p>', version: site.api.live.version + 1 }
    alice.type('two')
    await site.advance(3000)

    expect([outside.mock.calls, site.stored()]).toEqual([[[LIVE]], '<p>Changed outside</p>'])
  })

  test('a lost answer is settled by re-reading, the same way as a 412', async () => {
    const { site, alice } = await ready()
    const from = site.calls.length
    site.fault(component, 'hang')
    alice.type('one')
    await site.advance(25_000)

    expect([site.calls.slice(from).map(shape), site.stored()]).toEqual([['PATCH component', 'GET row', 'GET component', 'PATCH component'], '<p>Start one</p>'])
  })

  test('a write that lands after its relay timed out is still recognised as ours', async () => {
    const outside = vi.fn()
    const { site, bob } = await ready({ hooks: () => ({ outside }) })
    site.fault(call => component(call) && call.server === 'b', { delay: 20_000, landsAt: 12_000 })
    site.fault(component, { delay: 15_000 })
    bob.type('one')
    await site.advance(60_000)
    const writes = site.writes().filter(component)

    expect([outside.mock.calls, site.stored(), writes[0]!.server, writes.map(({ response }) => response?.status)]).toEqual([[], '<p>Start one</p>', 'b', [200, 412]])
  })

  test('a lost write whose re-read shows an earlier save of ours is written again', async () => {
    const { site, alice } = await ready()
    alice.type('one')
    await site.advance(3000)
    site.fault(component, 'hang')
    alice.type('two')
    await site.advance(30_000)

    expect(site.stored()).toBe('<p>Start one two</p>')
  })

  test('a save whose re-read fails is tried again after 2 s', async () => {
    const { site, alice } = await ready()
    site.fault(component, 'hang')
    site.fault(({ request }) => request.method === 'GET', 503, 4)
    alice.type('again')
    await site.advance(30_000)

    expect(site.stored()).toBe('<p>Start again</p>')
  })

  test('a 412 none of these explain is retried twice at once, then after 2 s', async () => {
    const { site, alice } = await ready()
    const from = site.writes().length
    site.api.conflicts = 3
    alice.type('one')
    await site.advance(1000)
    const soon = site.writes().length - from
    await site.advance(2000)

    expect([soon, site.writes().length - from, site.stored()]).toEqual([3, 4, '<p>Start one</p>'])
  })
})
