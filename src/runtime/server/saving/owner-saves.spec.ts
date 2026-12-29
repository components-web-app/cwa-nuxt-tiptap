import { afterEach, describe, expect, test, vi } from 'vitest'
import type * as Y from 'yjs'
import { decompressRelay } from '../linking/relay-write'
import { HOCUSPOCUS_REDIS, storeNothing } from '../owner/hocuspocus'
import { createOwnerSite, LIVE, rowFor, SITE } from '../../../../test/utils/owner-site'
import { REDIS } from '../../../../test/utils/fake-rooms'
import { createStateBlobs } from '../text/state-blob'
import { answersLocks, DRAFT, heardOn, publish, restore, runOp, startOp } from '../../../../test/utils/owner-ops'
import { TEST_TEXT } from '../../../../test/utils/signed-blobs'
import type { Call, OwnerSite } from '../../../../test/utils/owner-site'
import type { ApiResponse } from '../owner/ports'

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
    room.transact(() => line.insert(line.length, ' server'), REDIS)
    await site.advance(3000)

    expect(site.writes().slice(from).map(({ request }) => request.headers['x-cwa-background'])).toEqual([undefined, '1'])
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

  test('typing whose save met a new version still holding the room\'s HTML is saved again at once, with nothing typed since', async () => {
    const { site, alice } = await ready()
    site.api.live = { ...site.api.live, version: site.api.live.version + 1 }
    alice.type('one')
    await site.advance(2000)

    expect(site.stored()).toBe('<p>Start one</p>')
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

  test('a save that failed with nobody connected is held for 10 minutes, and then the server warns, naming the text', { timeout: 30_000 }, async () => {
    const warned: string[] = []
    const site = await createOwnerSite({ hooks: () => ({ warn: message => warned.push(message) }) })
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    site.fault(() => true, 503, 1000)
    alice.type('unsaved')
    alice.close()
    await site.advance(9 * 60_000)
    const held = [site.owners(), site.owner('a')!.room()!.doc && site.texts.toHtml(site.owner('a')!.room()!.doc)]
    await site.advance(61_000 + 5000)

    expect([held, site.owners(), await site.lease(), site.stored(), warned]).toEqual([[['a'], '<p>Start unsaved</p>'], [], null, '<p>Start</p>', [expect.stringContaining(`${LIVE} (html)`)]])
  })

  test('the 10 minutes start again when someone came back to the text and left while it still could not save', { timeout: 30_000 }, async () => {
    const site = await createOwnerSite()
    const alice = await site.open('a', 'alice')
    await site.advance(1000)
    site.fault(() => true, 503, 1000)
    alice.type('unsaved')
    alice.close()
    await site.advance(8 * 60_000)
    const back = await site.open('a', 'alice')
    await site.advance(5 * 60_000)
    back.close()
    await site.advance(9 * 60_000)
    const held = site.owners()
    await site.advance(61_000 + 5000)

    expect([held, site.owners(), site.stored()]).toEqual([['a'], [], '<p>Start</p>'])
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

  test('a cut save its op gave up on never writes into a target a later op moved to', async () => {
    const { site, alice } = await ready()
    answersLocks(alice)
    site.fault(component, () => new Promise<ApiResponse>(resolve => site.clock.after(15_000, () => resolve({ status: 500, headers: {}, body: { detail: 'fault' } }))) as never)
    alice.type('slow')
    await site.advance(1000)
    alice.type('cut')
    const op = await startOp(site, 'a', restore())
    await site.advance(11_000)
    const from = site.writes().length
    site.api.live = { html: '<p>Outside</p>', version: site.api.live.version + 1 }
    alice.send({ type: 'refresh' })
    await site.advance(10_000)

    expect([op.told('fail').length, site.writes().slice(from).filter(component).map(({ request }) => request.body), site.stored()]).toEqual([1, [], '<p>Outside</p>'])
  })
})

describe('a row that can\'t be used, met while saving', () => {
  test('is written over by the save, when the version still holds our last saved HTML', async () => {
    const other = createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT)
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 }, state: { ...rowFor(['Start']), forVersion: 1 } })
    const window = await site.open('a')
    await site.advance(1000)
    window.type('one')
    await site.advance(3000)
    site.api.state = { ...site.api.state!, state: other.encode({ ...site.storedState()!, lineage: 'l-2' }, site.api.state!.htmlHash), version: site.api.state!.version + 1 }
    const before = site.writes().length
    window.type('two')
    await site.advance(10_000)

    expect([site.stored(), site.projected(), site.storedState()?.lineage, site.writes().length - before]).toEqual(['<p>Start one two</p>', '<p>Start one two</p>', 'l-1', 2])
  })

  test('on a published version with no draft, never holds up the save, which makes the draft, and is written over by the next Publish', async () => {
    const other = createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT)
    const site = await createOwnerSite({ publishable: true, live: { html: '<p>Start</p>', version: 1 }, state: { ...rowFor(['Start']), forVersion: 1 } })
    const window = await site.open('a')
    await site.advance(1000)
    site.api.state = { ...site.api.state!, state: other.encode({ ...site.storedState()!, lineage: 'l-2' }, site.api.state!.htmlHash), version: site.api.state!.version + 1 }
    const before = site.writes().length
    window.type('two')
    await site.advance(10_000)
    const saved = [site.writes().length - before, site.api.draft?.html, site.storedState(DRAFT)?.lineage]
    await runOp(site, 'a', publish(), () => site.api.publish())

    expect([saved, site.api.draft, site.stored(), site.projected(), site.storedState()?.lineage]).toEqual([[1, '<p>Start two</p>', 'l-1'], undefined, '<p>Start two</p>', '<p>Start two</p>', 'l-1'])
  })

  test('is written over by the change from outside it meets, when the version holds other HTML', async () => {
    const other = createStateBlobs('another secret, of at least 32 characters').of(TEST_TEXT)
    const site = await createOwnerSite({ live: { html: '<p>Start</p>', version: 1 }, state: { ...rowFor(['Start']), forVersion: 1 } })
    const window = await site.open('a')
    await site.advance(1000)
    site.api.live = { html: '<p>Changed</p>', version: 2 }
    site.api.state = { ...site.api.state!, state: other.encode({ ...site.storedState()!, lineage: 'l-2' }, site.api.state!.htmlHash), version: site.api.state!.version + 1, forVersion: 2 }
    window.type('typed')
    await site.advance(10_000)

    expect([site.stored(), site.projected(), site.storedState()?.lineage]).toEqual(['<p>Changed</p>', '<p>Changed</p>', 'l-1'])
  })
})

describe('a draft deleted outside that this server missed', () => {
  test('is not tried again and again through a server that never saw it: the owner reads the live version and its next save makes a new draft', async () => {
    const { site, alice, bob } = await ready({ publishable: true, live: { html: '<p>Start</p>', version: 1 }, state: { ...rowFor(['Start']), forVersion: 1 } })
    answersLocks(bob)
    alice.type('first')
    await site.advance(5000)
    const made = site.api.draft?.iri
    alice.close()
    await site.advance(15_000)
    site.api.discard()

    bob.type('after')
    await site.advance(20_000)
    bob.type('later')
    await site.advance(10_000)

    expect([made, site.api.draft?.iri !== made, site.api.draft?.html.includes('later'), site.api.draft?.html.includes('first')]).toEqual([`${LIVE}-draft-1`, true, true, false])
  })
})

describe('a draft deleted outside the editor', () => {
  test('is found gone by a save as someone on a server that never wrote to it, so their typing meets the change from outside instead of never saving', async () => {
    const site = await createOwnerSite({ publishable: true })
    const heard = heardOn(site)
    const bob = await site.open('b', 'bob', { prepare: answersLocks })
    await site.advance(1000)
    bob.type('drafted')
    await site.advance(3000)
    const alice = await site.open('a', 'alice', { prepare: answersLocks })
    await site.advance(1000)
    bob.close()
    await site.advance(15_000)
    const drafted = site.api.draft?.html
    site.api.discard()
    alice.type('mine')
    await site.advance(15_000)

    expect([drafted, site.owners(), site.owner('b')?.room()?.target.iri, heard.of('unlock').map(({ notice }) => notice), site.owner('b')?.room()?.target.html]).toEqual(['<p>Start drafted</p>', ['b'], LIVE, ['Changed outside the editor'], '<p>Start</p>'])
  })
})
