import { describe, expect, test, vi } from 'vitest'
import { createRecordsLink, RECORDS } from './records-link'
import { createCatchUp } from './peer-catch-up'
import type { Bus } from './peer-catch-up'
import * as Y from 'yjs'
import { Document } from '@hocuspocus/server'
import { hub } from '../../../../test/utils/catch-up-bus'
import { createRecords, holdsOf, ledgerOf, outsideOf, setLedger, viewOf, waitsIn } from '../text/records'
import { createBusyHold } from '../saving/busy-hold'

const NAME = 'text'
const LIVE = '/_api/component/html_contents/1'
const REDIS = { source: 'redis' }
const LOCAL = { source: 'local' }
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms))

function switchable(bus: Bus) {
  const readies: (() => void)[] = []
  const state = { down: false }
  return {
    state,
    back: () => {
      state.down = false
      readies.forEach(ready => ready())
    },
    bus: {
      publish: async (channel, message) => {
        if (state.down) {
          throw new Error('Connection is closed.')
        }
        return bus.publish(channel, message)
      },
      listen: (handler, channels) => bus.listen((channel, message) => state.down || handler(channel, message), channels),
      subscribers: async (channel) => {
        if (state.down) {
          throw new Error('Connection is closed.')
        }
        return bus.subscribers(channel)
      },
      ready: listener => readies.push(listener),
    } satisfies Bus,
  }
}

function oneSubscriber(bus: Bus): Bus {
  const handlers: ((channel: string, message: string) => void)[] = []
  const channels = new Set<string>()
  return {
    ...bus,
    async listen(handler, wanted) {
      handlers.push(handler)
      const added = wanted.filter(channel => !channels.has(channel))
      added.forEach(channel => channels.add(channel))
      added.length && await bus.listen((channel, message) => handlers.forEach(each => each(channel, message)), added)
    },
  }
}

function servers(count = 2, delay = 0) {
  const bus = hub()
  return Array.from({ length: count }, (_, at) => {
    const link = createRecordsLink(bus.busFor(delay), `server ${at}`, REDIS)
    const records = createRecords()
    return { link, records, unlink: link.link(NAME, records) }
  })
}

describe('the records a text\'s servers share through Redis', () => {
  test('a lock taken on one linked server makes windows on the other read-only, and ends there when released', async () => {
    const [one, two] = servers()
    const busy = createBusyHold<object>(one!.records, LOCAL, { free: () => {} })
    const window = {}
    busy.ask(window, 'publishing')
    busy.take(window, 'publishing')
    await vi.waitFor(() => expect(viewOf(two!.records, LIVE).held?.reason).toBe('publishing'))
    busy.ask(window, false)

    await vi.waitFor(() => expect(viewOf(two!.records, LIVE).held).toBeUndefined())
  })

  test('a server that loads a text while a question is open on another catches it up before it reads the text, and takes out typing until the question ends', async () => {
    const bus = hub()
    const one = createRecordsLink(bus.busFor(), 'one', REDIS)
    const asking = createRecords()
    one.link(NAME, asking)
    outsideOf(asking).set('replaced', { id: 'l 2', html: '<p>Mine</p>', theirs: 'Restored', asked: [1], until: Date.now() + 120_000 })
    const two = createRecordsLink(bus.busFor(5), 'two', REDIS)
    const loading = createRecords()
    two.link(NAME, loading)

    await two.catchUp(NAME, loading)
    const caught = waitsIn(loading)
    outsideOf(asking).delete('replaced')

    await vi.waitFor(() => expect([caught, waitsIn(loading)]).toEqual([true, false]))
  })

  test('a catch-up with no other server, or with Redis away, waits for nothing', async () => {
    const alone = createRecordsLink(hub().busFor(), 'alone', REDIS)
    const away = createRecordsLink(hub().busFor(0, true), 'away', REDIS)
    const started = Date.now()

    await Promise.all([alone.catchUp(NAME, createRecords()), away.catchUp(NAME, createRecords())])

    expect(Date.now() - started).toBeLessThan(500)
  })

  test('records changed on either server while Redis was away are caught up on both once it is back', async () => {
    const bus = hub()
    const [a, b] = [switchable(bus.busFor()), switchable(bus.busFor())]
    const [one, two] = [createRecordsLink(a.bus, 'one', REDIS), createRecordsLink(b.bus, 'two', REDIS)]
    const [mine, theirs] = [createRecords(), createRecords()]
    one.link(NAME, mine)
    two.link(NAME, theirs)
    a.state.down = true
    b.state.down = true
    holdsOf(mine).set('here', { reason: 'publishing', until: Date.now() + 30_000 })
    outsideOf(theirs).set('applying', true)
    await settle()
    const away = [holdsOf(theirs).size, waitsIn(mine)]

    a.back()
    b.back()

    await vi.waitFor(() => expect([away, holdsOf(theirs).size, waitsIn(mine)]).toEqual([[0, false], 1, true]))
  })

  test('an update that arrives before one it builds on is healed by asking the others for what is missing', async () => {
    const bus = hub()
    const one = createRecordsLink(bus.busFor(), 'one', REDIS)
    const two = createRecordsLink(bus.busFor(), 'two', REDIS)
    const [mine, theirs] = [createRecords(), createRecords()]
    one.link(NAME, mine)
    outsideOf(mine).set('applying', true)
    await settle()
    two.link(NAME, theirs)
    outsideOf(mine).set('applying', false)

    await vi.waitFor(() => expect([outsideOf(theirs).get('applying'), theirs.store.pendingStructs]).toEqual([false, null]))
  })

  test('an update built on one that no server holds any more is asked for once, and the servers do not keep asking each other for it', async () => {
    const bus = hub()
    const [one, two] = [createRecords(), createRecords()]
    createRecordsLink(bus.busFor(), 'one', REDIS).link(NAME, one)
    createRecordsLink(bus.busFor(), 'two', REDIS).link(NAME, two)
    const gone = createRecords()
    outsideOf(gone).set('applying', true)
    const before = Y.encodeStateVector(gone)
    outsideOf(gone).set('applying', false)
    await bus.busFor().publish(RECORDS, JSON.stringify({ from: 'gone', name: NAME, update: Buffer.from(Y.encodeStateAsUpdate(gone, before)).toString('base64') }))
    await settle(100)
    const asked = bus.sent.length

    await settle(100)

    expect([asked < 10, bus.sent.length - asked, !!one.store.pendingStructs, !!two.store.pendingStructs]).toEqual([true, 0, true, true])
  })

  test('the record of saves from an older row that crosses from another server is replaced by the newer one, on both', async () => {
    const [one, two] = servers()
    one!.records.clientID = 1
    two!.records.clientID = 2
    one!.unlink()
    two!.unlink()
    setLedger(one!.records, { basedOn: 3, at: { iri: LIVE, version: 3, html: '<p>Three</p>' }, claims: [], kept: [] }, LOCAL)
    setLedger(two!.records, { basedOn: 2, at: { iri: LIVE, version: 2, html: '<p>Two</p>' }, claims: [], kept: [] }, LOCAL)
    one!.link.link(NAME, one!.records)
    two!.link.link(NAME, two!.records)
    await one!.link.catchUp(NAME, one!.records)
    await two!.link.catchUp(NAME, two!.records)

    await vi.waitFor(() => expect([ledgerOf(one!.records).basedOn, ledgerOf(two!.records).basedOn]).toEqual([3, 3]))
  })

  test('shares one Redis subscriber with the catch-up before a change from outside, neither answering the other', async () => {
    const bus = hub()
    const [a, b] = [oneSubscriber(bus.busFor(5)), oneSubscriber(bus.busFor(0))]
    const doc = new Document(NAME)
    doc.getText('t').insert(0, 'held there')
    doc.awareness.states.set(7, {})
    const records = createRecords()
    holdsOf(records).set('there', { reason: 'publishing', until: Date.now() + 30_000 })
    createCatchUp(a, 'one', () => doc, REDIS)
    createRecordsLink(a, 'one', REDIS).link(NAME, records)
    const [content, held] = [new Y.Doc(), createRecords()]
    const catchUp = createCatchUp(b, 'two', () => undefined, REDIS)
    const link = createRecordsLink(b, 'two', REDIS)
    link.link(NAME, held)

    const [windows] = await Promise.all([catchUp(NAME, content), link.catchUp(NAME, held)])

    expect([windows, content.getText('t').toString(), holdsOf(held).size]).toEqual([[7], 'held there', 1])
  })
})
