import { afterEach, describe, expect, test, vi } from 'vitest'
import type * as Y from 'yjs'
import { decodeStateBlob } from '../text/state-blob'
import { decompressRelay } from '../linking/relay-write'
import { HOCUSPOCUS_REDIS, storeNothing } from '../owning/hocuspocus'
import { createOwnerSite, LIVE, SITE } from '../../../../test/utils/owner-site'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'

const isState = ({ url }: Call) => url.includes('/_/collaboration_states')
const component = (call: Call) => !isState(call) && call.request.method === 'PATCH'
const cookies = (site: OwnerSite, from = 0) => site.writes().slice(from).map(({ request }) => request.headers.cookie)

function relayed(site: OwnerSite, server: string) {
  const heard: { kind: string }[] = []
  const client = site.redis.client(`test:relay:${server}`)
  client.on('message', (_channel, message) => {
    const decoded = decompressRelay(message)
    decoded?.type === 'write' && heard.push(decoded)
  })
  client.subscribe(`${SITE}:relay:${server}`)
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

afterEach(() => {
  vi.useRealTimers()
})

describe('the one-write save', () => {
  test('only the owner writes a text to the API; a relay never does on its own (I11)', async () => {
    const { site, alice, bob } = await ready()
    const asked = relayed(site, 'b')
    const from = site.calls.length
    bob.type('bob')
    await site.advance(3000)
    alice.type('alice')
    bob.type('again')
    await site.advance(3000)
    const onB = site.calls.slice(from).filter(({ server }) => server === 'b')

    expect([site.owners(), onB.length, onB.length === asked.length, site.calls.slice(from).every(({ server }) => server === 'a' || server === 'b')]).toEqual([['a'], 1, true, true])
  })

  test('a save writes the HTML projected from one snapshot of the room', async () => {
    const { site, alice, bob } = await ready()
    alice.type('one')
    bob.type('two')
    await site.advance(3000)
    alice.type('three')
    await site.advance(3000)

    expect([site.stored(), site.projected(), site.stored()?.includes('three')]).toEqual([site.projected(), alice.html(), true])
  })

  test('a changed HTML is one component write carrying its state, If-Match on both', async () => {
    const { site, alice } = await ready()
    const from = site.writes().length
    const rowVersion = site.api.state!.version
    alice.type('typed')
    await site.advance(3000)
    const [write, ...more] = site.writes().slice(from)

    expect([more, component(write!), write!.request.headers['if-match'], write!.request.body]).toEqual([[], true, '"1"', { html: '<p>Start typed</p>', collaborationStates: { html: { state: site.api.state!.state, htmlHash: site.api.state!.htmlHash, version: rowVersion } } }])
  })

  test('an unchanged HTML is a state-only PATCH', async () => {
    const { site, alice } = await ready()
    const from = site.writes().length
    alice.type('x')
    alice.erase(2)
    await site.advance(3000)
    const writes = site.writes().slice(from)

    expect([writes.map(isState), writes[0]!.request.method, Object.keys(writes[0]!.request.body as object).sort(), site.api.live.version]).toEqual([[true], 'PATCH', ['htmlHash', 'state'], 1])
  })

  test('a save uses the cookie of an open connection that typed since the last save', async () => {
    const { site, alice, bob } = await ready()
    const from = site.writes().length
    bob.type('bob')
    await site.advance(3000)
    alice.type('alice')
    await site.advance(3000)

    expect(cookies(site, from)).toEqual(['bob', 'alice'])
  })

  test('a typist on the owner\'s own server is chosen before one elsewhere', async () => {
    const { site, alice, bob } = await ready()
    const from = site.writes().length
    bob.type('bob')
    alice.type('alice')
    bob.type('later')
    await site.advance(3000)

    expect(cookies(site, from)).toEqual(['alice'])
  })

  test('a closed connection\'s cookie is never used, except for its own leaving save', async () => {
    const { site, alice, bob } = await ready()
    const from = site.writes().length
    bob.type('bob')
    bob.close()
    await site.advance(3000)
    const leaving = cookies(site, from)
    alice.type('alice')
    await site.advance(30_000)

    expect([leaving, cookies(site, from), site.stored()]).toEqual([['bob'], ['bob', 'alice'], '<p>Start bob alice</p>'])
  })

  test('a save no recent typing caused carries X-CWA-Background: 1', async () => {
    const { site, alice } = await ready()
    const from = site.writes().length
    alice.type('typed')
    await site.advance(3000)
    const room = site.server('a').rooms.doc(alice.room)
    const line = (room.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    room.transact(() => line.insert(line.length, ' server'), { source: 'local' })
    await site.advance(3000)

    expect(site.writes().slice(from).map(({ request }) => request.headers['x-cwa-background'])).toEqual([undefined, '1'])
  })

  test('the owner sends one save at a time, and the next waits for the last\'s answer', async () => {
    const { site, alice } = await ready()
    const from = site.writes().length
    site.fault(component, { delay: 5000 })
    alice.type('one')
    await site.advance(2000)
    alice.type('two')
    await site.advance(2900)
    const during = site.writes().length - from
    await site.advance(3000)

    expect([during, site.writes().length - from, site.stored()]).toEqual([1, 2, '<p>Start one two</p>'])
  })

  test('a save stores exactly the y it wrote, never the room at answer time', async () => {
    const { site, alice } = await ready()
    site.fault(component, { delay: 2000 })
    alice.type('one')
    await site.advance(1000)
    alice.type('two')
    await site.advance(1500)
    const sent = decodeStateBlob((site.writes().at(-1)!.request.body as { collaborationStates: { html: { state: string } } }).collaborationStates.html.state)!.y
    const held = site.owner('a')!.version(LIVE)!.saved.y

    expect(Buffer.from(held).equals(Buffer.from(sent))).toBe(true)
  })

  test('typing that arrives during a save is saved by the next one', async () => {
    const { site, alice, bob } = await ready()
    site.fault(component, { delay: 2000 })
    alice.type('one')
    await site.advance(1000)
    bob.type('two')
    await site.advance(5000)

    expect([site.stored(), site.projected()]).toEqual(['<p>Start one two</p>', '<p>Start one two</p>'])
  })

  test('a save with nothing new writes nothing', async () => {
    const { site, alice } = await ready()
    alice.type('one')
    await site.advance(3000)
    const from = site.writes().length

    expect([await site.owner('a')!.flush(), site.writes().length - from]).toEqual([true, 0])
  })

  test('a flush is answered once the owner\'s write for it lands', async () => {
    const { site, alice } = await ready()
    site.fault(component, { delay: 3000 })
    alice.type('one')
    let answered = false
    site.owner('a')!.flush().then(() => answered = true)
    await site.advance(2900)
    const early = answered
    await site.advance(200)

    expect([early, answered, site.stored()]).toEqual([false, true, '<p>Start one</p>'])
  })

  test('a window\'s flush through its own server is answered with the stored item once a save holds its typing', async () => {
    const { site, bob } = await ready()
    site.fault(component, { delay: 3000 })
    bob.type('two')
    let answer: unknown = 'waiting'
    site.server('b').owning.relay.flush(bob.id).then(item => answer = item)
    await site.advance(2900)
    const early = answer
    await site.advance(1000)

    expect([early, answer]).toEqual(['waiting', expect.objectContaining({ '@id': LIVE, 'html': '<p>Start two</p>' })])
  })

  test('a window\'s flush whose typing no save holds within 8 s is answered with nothing, so its saver shows it unsaved', async () => {
    const { site, bob } = await ready()
    site.fault(component, 500, 20)
    bob.type('two')
    let answer: unknown = 'waiting'
    site.server('b').owning.relay.flush(bob.id).then(item => answer = item)
    await site.advance(7900)
    const early = answer
    await site.advance(200)

    expect([early, answer]).toEqual(['waiting', undefined])
  })

  test('a window that typed nothing is answered at once with the stored item', async () => {
    const { site, bob } = await ready()
    let answer: unknown
    site.server('b').owning.relay.flush(bob.id).then(item => answer = item)
    await site.settle()

    expect(answer).toEqual(expect.objectContaining({ '@id': LIVE, 'html': '<p>Start</p>' }))
  })

  test('on shutdown the owner saves within the limit, naming what stays unsaved', async () => {
    const { site, alice } = await ready()
    site.fault(() => true, 'hang', 10)
    alice.type('one')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const warn = vi.fn()
    const stopping = site.owner('a')!.shutdown(1000, warn)
    await vi.advanceTimersByTimeAsync(1000)
    await stopping

    expect(warn.mock.calls).toEqual([[[alice.room]]])
  })

  test('on shutdown with the API refusing at once, the owner names what stays unsaved', async () => {
    const { site, alice } = await ready()
    site.fault(() => true, 503, 10)
    alice.type('one')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const warn = vi.fn()
    const stopping = site.owner('a')!.shutdown(1000, warn)
    await vi.advanceTimersByTimeAsync(1000)
    await stopping

    expect(warn.mock.calls).toEqual([[[alice.room]]])
  })

  test('Hocuspocus\'s own store never writes, and its lock is off (lockTimeout: 0)', async () => {
    const { site } = await ready()
    const from = site.calls.length

    await storeNothing.onStoreDocument()

    expect([HOCUSPOCUS_REDIS.lockTimeout, site.calls.length - from]).toEqual([0, 0])
  })

  test('a state the API refuses as invalid fails after one request, naming why', async () => {
    const failed = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ failed }) })
    const from = site.writes().length
    site.fault(() => true, () => ({ status: 422, headers: {}, body: { violations: [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] } }))
    alice.type('one')
    await site.advance(30_000)

    expect([site.writes().length - from, failed.mock.calls]).toEqual([1, [[LIVE, 422, 'htmlHash: This value is too long. It should have 255 characters or less.']]])
  })

  test('a state the API refuses as invalid while someone types on is tried again only as they type, and reported once', async () => {
    const failed = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ failed }) })
    const from = site.writes().length
    site.fault(() => true, () => ({ status: 422, headers: {}, body: { violations: [{ propertyPath: 'htmlHash', message: 'This value is too long. It should have 255 characters or less.' }] } }), 1000)
    for (let word = 0; word < 10; word++) {
      alice.type(`w${word}`)
      await site.advance(400)
    }
    await site.advance(10_000)

    expect([site.writes().length - from <= 4, failed.mock.calls.length]).toEqual([true, 1])
  })

  test('a save refused as too large is not retried; one that found the API down is', async () => {
    const { site, alice } = await ready()
    const from = site.writes().length
    site.fault(() => true, () => ({ status: 422, headers: {}, body: { violations: [{ propertyPath: 'state', message: 'This value is too long.' }] } }))
    alice.type('large')
    await site.advance(30_000)
    const large = site.writes().length - from
    site.fault(() => true, 503)
    alice.type('down')
    await site.advance(30_000)

    expect([large, site.writes().length - from, site.stored()]).toEqual([1, 3, '<p>Start large down</p>'])
  })

  test('a save that failed with nobody connected is held for 10 minutes', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    site.fault(() => true, 503, 1000)
    alice.type('unsaved')
    alice.close()
    await site.advance(9 * 60_000)
    const held = [site.owners(), site.owner('a')!.version(LIVE)!.doc && site.texts.toHtml(site.owner('a')!.version(LIVE)!.doc)]
    await site.advance(61_000 + 5000)

    expect([held, site.owners(), await site.lease(), site.stored()]).toEqual([[['a'], '<p>Start unsaved</p>'], [], null, '<p>Start</p>'])
  })

  test('a save that failed with nobody connected is saved once someone comes back to the text', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    let down = true
    site.fault(() => down, 503, 1000)
    alice.type('unsaved')
    alice.close()
    await site.advance(15_000)
    down = false
    await site.open('a', 'alice')
    await site.advance(5000)

    expect(site.stored()).toBe('<p>Start unsaved</p>')
  })

  test('a save that failed with nobody connected is saved once the same tab comes back to the text', async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    let down = true
    site.fault(() => down, 503, 1000)
    alice.type('unsaved')
    alice.close()
    await site.advance(15_000)
    down = false
    await site.open('a', 'alice', { id: alice.id })
    await site.advance(5000)

    expect(site.stored()).toBe('<p>Start unsaved</p>')
  })

  test('saving, saved and failed reach useCwaFieldSaver', async () => {
    const report = vi.fn()
    const { site, alice } = await ready({ hooks: () => ({ report }) })
    alice.type('one')
    await site.advance(3000)
    site.fault(() => true, 503)
    alice.type('two')
    await site.advance(1000)
    site.fault(() => true, 403)
    await site.advance(2000)

    expect(report.mock.calls.map(([room, message, conn]) => [room, JSON.parse(message), conn])).toEqual([
      [alice.room, { saving: true }, undefined],
      [alice.room, { saved: expect.objectContaining({ '@id': LIVE }) }, undefined],
      [alice.room, { saving: true }, undefined],
      [alice.room, { failed: 503 }, undefined],
      [alice.room, { saving: true }, undefined],
      [alice.room, { failed: 403 }, alice.id],
    ])
  })
})
