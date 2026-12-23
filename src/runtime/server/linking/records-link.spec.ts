import { afterEach, describe, expect, test, vi } from 'vitest'
import { createRecordsLink, RECORDS } from './records-link'
import { createCatchUp } from './peer-catch-up'
import type { Bus } from './peer-catch-up'
import * as Y from 'yjs'
import { Document } from '@hocuspocus/server'
import { hub, lossyHub } from '../../../../test/utils/catch-up-bus'
import { createRecords, ledgerOf, outsideOf, setLedger, viewOf, waitsIn } from '../text/records'
import { createBusyHold } from '../saving/busy-hold'
import { createServerStates, leave, setMine } from '../text/server-state'
import type { ServerStates } from '../text/server-state'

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
    const states = createServerStates(records)
    return { link, records, states, unlink: link.link(NAME, records, states) }
  })
}

describe('the records a text\'s servers share through Redis', () => {
  test('a lock taken on one linked server makes windows on the other read-only, and ends there when released', async () => {
    const [one, two] = servers()
    const busy = createBusyHold<object>(one!.states, { free: () => {} })
    const window = {}
    busy.ask(window, 'publishing')
    busy.take(window, 'publishing')
    await vi.waitFor(() => expect(viewOf(two!.records, two!.states, LIVE).held?.reason).toBe('publishing'))
    busy.ask(window, false)

    await vi.waitFor(() => expect(viewOf(two!.records, two!.states, LIVE).held).toBeUndefined())
  })

  test('a server that loads a text while a question is open on another catches it up before it reads the text, and takes out typing until the question ends', async () => {
    const bus = hub()
    const one = createRecordsLink(bus.busFor(), 'one', REDIS)
    const asking = createRecords()
    one.link(NAME, asking, createServerStates(asking))
    outsideOf(asking).set('replaced', { id: 'l 2', by: asking.clientID, html: '<p>Mine</p>', theirs: 'Restored', asked: [1], until: Date.now() + 120_000 })
    const two = createRecordsLink(bus.busFor(5), 'two', REDIS)
    const loading = createRecords()
    const states = createServerStates(loading)
    two.link(NAME, loading, states)

    await two.catchUp(NAME, loading)
    const caught = waitsIn(loading, states)
    outsideOf(asking).delete('replaced')

    await vi.waitFor(() => expect([caught, waitsIn(loading, states)]).toEqual([true, false]))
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
    const [mineStates, theirStates] = [createServerStates(mine), createServerStates(theirs)]
    one.link(NAME, mine, mineStates)
    two.link(NAME, theirs, theirStates)
    a.state.down = true
    b.state.down = true
    setMine(mineStates, { holds: { here: { reason: 'publishing', until: Date.now() + 30_000 } } })
    outsideOf(theirs).set('replaced', { id: 'l 2', by: theirs.clientID, html: '<p>Mine</p>', theirs: 'Restored', asked: [1] })
    await settle()
    const away = [!!viewOf(theirs, theirStates, LIVE).held, waitsIn(mine, mineStates)]

    a.back()
    b.back()

    await vi.waitFor(() => expect([away, !!viewOf(theirs, theirStates, LIVE).held, waitsIn(mine, mineStates)]).toEqual([[false, false], true, true]))
  })

  test('an update that arrives before one it builds on is healed by asking the others for what is missing', async () => {
    const bus = hub()
    const one = createRecordsLink(bus.busFor(), 'one', REDIS)
    const two = createRecordsLink(bus.busFor(), 'two', REDIS)
    const [mine, theirs] = [createRecords(), createRecords()]
    one.link(NAME, mine, createServerStates(mine))
    outsideOf(mine).set('since', 1)
    await settle()
    two.link(NAME, theirs, createServerStates(theirs))
    outsideOf(mine).set('since', 2)

    await vi.waitFor(() => expect([outsideOf(theirs).get('since'), theirs.store.pendingStructs]).toEqual([2, null]))
  })

  test('an update built on one that no server holds any more is asked for once, and the servers do not keep asking each other for it', async () => {
    const bus = hub()
    const [one, two] = [createRecords(), createRecords()]
    createRecordsLink(bus.busFor(), 'one', REDIS).link(NAME, one, createServerStates(one))
    createRecordsLink(bus.busFor(), 'two', REDIS).link(NAME, two, createServerStates(two))
    const gone = createRecords()
    outsideOf(gone).set('since', 1)
    const before = Y.encodeStateVector(gone)
    outsideOf(gone).set('since', 2)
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
    one!.link.link(NAME, one!.records, one!.states)
    two!.link.link(NAME, two!.records, two!.states)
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
    const states = createServerStates(records)
    setMine(states, { holds: { there: { reason: 'publishing', until: Date.now() + 30_000 } } })
    createCatchUp(a, 'one', () => doc, REDIS)
    createRecordsLink(a, 'one', REDIS).link(NAME, records, states)
    const [content, held] = [new Y.Doc(), createRecords()]
    const heldStates = createServerStates(held)
    const catchUp = createCatchUp(b, 'two', () => undefined, REDIS)
    const link = createRecordsLink(b, 'two', REDIS)
    link.link(NAME, held, heldStates)

    const [windows] = await Promise.all([catchUp(NAME, content), link.catchUp(NAME, held)])

    expect([windows, content.getText('t').toString(), viewOf(held, heldStates, LIVE).held?.reason]).toEqual([[7], 'held there', 'publishing'])
  })
})

describe('what each of a text\'s linked servers is doing with it, shared beside its records', () => {
  const HELD = { reason: 'publishing' as const, until: 0 }

  afterEach(() => {
    vi.useRealTimers()
  })

  function onLossyBus(count: number, bus = lossyHub()) {
    return Array.from({ length: count }, (_, at) => {
      const id = `server ${at}`
      const link = createRecordsLink(bus.busFor(id), id, REDIS)
      const records = createRecords()
      const states = createServerStates(records)
      return { id, link, records, states, unlink: link.link(NAME, records, states), bus }
    })
  }

  const viewOn = (server: { records: Y.Doc, states: ServerStates }) => viewOf(server.records, server.states, LIVE)

  async function seconds(count: number, each: () => void = () => {}) {
    for (let second = 0; second < count; second++) {
      await vi.advanceTimersByTimeAsync(1000)
      each()
    }
  }

  test('a slow but live server keeps its state on the others past many 30-second spans while it renews, even when 4 of its publishes in a row are lost', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const [slow, other] = onLossyBus(2)
    setMine(slow!.states, { typed: [7] })
    await vi.advanceTimersByTimeAsync(0)
    const seen = new Set<string>()

    for (let span = 0; span < 6; span++) {
      slow!.bus.lose(slow!.id, 4)
      await seconds(25, () => seen.add(JSON.stringify(viewOn(other!).typed)))
    }

    expect([...seen]).toEqual(['[7]'])
  })

  test('a server that unloads a text cleanly, with typing unsaved, is gone from the others\' views at once, and sends nothing after', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const [leaving, staying] = onLossyBus(2)
    setMine(leaving!.states, { typed: [7], holds: { here: HELD } })
    await vi.advanceTimersByTimeAsync(0)
    const before = viewOn(staying!)
    const sent = leaving!.bus.sent.length

    leave(leaving!.states, leaving!.unlink)
    await vi.advanceTimersByTimeAsync(0)
    const after = viewOn(staying!)
    await seconds(60)

    expect([before.typed, !!before.held, after.typed, !!after.held, leaving!.bus.sent.slice(sent).filter(({ from }) => from === leaving!.id).length]).toEqual([[7], true, [], false, 1])
  })

  test('a server that crashes while it applies a change from outside frees every window on the others after 30 seconds of silence, and not before', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const [crashing, one, two] = onLossyBus(3)
    setMine(crashing!.states, { applying: true })
    await vi.advanceTimersByTimeAsync(0)
    const waited = [viewOn(one!).waits, viewOn(two!).waits]

    crashing!.bus.cut(crashing!.id)
    await seconds(27)
    const silent = [viewOn(one!).waits, viewOn(two!).waits]
    await seconds(6)

    expect([waited, silent, [viewOn(one!).waits, viewOn(two!).waits]]).toEqual([[true, true], [true, true], [false, false]])
  })

  test('a server that drops another for silence never removes it from a third that still hears it', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const [deaf, heard, third] = onLossyBus(3)
    setMine(heard!.states, { typed: [7] })
    await vi.advanceTimersByTimeAsync(0)
    heard!.bus.cut(heard!.id, deaf!.id)
    const onThird = new Set<string>()

    await seconds(40, () => onThird.add(JSON.stringify(viewOn(third!).typed)))

    expect([viewOn(deaf!).typed, [...onThird]]).toEqual([[], ['[7]']])
  })

  test('each renewal is one publish by its own server, never sent on by another, also when one drops another for silence', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const servers = onLossyBus(3)
    servers.forEach(({ states }) => setMine(states, {}))
    await vi.advanceTimersByTimeAsync(0)
    const bus = servers[0]!.bus
    bus.cut(servers[1]!.id, servers[0]!.id)
    const from = bus.sent.length

    await seconds(40)
    const sent = bus.sent.slice(from).filter(({ message }) => message.includes('"awareness"'))

    expect([servers[0]!.states.getStates().has(servers[1]!.states.clientID), servers.map(({ id }) => sent.filter(message => message.from === id).length)]).toEqual([false, [8, 8, 8]])
  })

  test('a server that has just loaded a text sees another\'s hold and its applying of a change from outside once caught up, before its first view', async () => {
    const bus = lossyHub()
    const [holding] = onLossyBus(1, bus)
    setMine(holding!.states, { applying: true, holds: { there: { ...HELD, until: Date.now() + 30_000 } } })
    await settle()
    const link = createRecordsLink(bus.busFor('loading'), 'loading', REDIS)
    const records = createRecords()
    const states = createServerStates(records)
    link.link(NAME, records, states)

    await link.catchUp(NAME, records)

    expect([viewOf(records, states, LIVE).waits, viewOf(records, states, LIVE).held?.reason]).toEqual([true, 'publishing'])
  })

  test('a live server that Redis could not reach for over 30 seconds is dropped by the others, and taken back once Redis is back', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const bus = hub()
    const [a, b] = [switchable(bus.busFor()), switchable(bus.busFor())]
    const [one, two] = [createRecordsLink(a.bus, 'one', REDIS), createRecordsLink(b.bus, 'two', REDIS)]
    const [away, staying] = [createRecords(), createRecords()].map(records => ({ records, states: createServerStates(records) }))
    one.link(NAME, away!.records, away!.states)
    two.link(NAME, staying!.records, staying!.states)
    setMine(away!.states, { typed: [7] })
    await vi.advanceTimersByTimeAsync(10)
    a.state.down = true

    await seconds(35)
    const dropped = viewOf(staying!.records, staying!.states, LIVE).typed
    a.back()
    await vi.advanceTimersByTimeAsync(10)

    expect([dropped, viewOf(staying!.records, staying!.states, LIVE).typed, viewOf(away!.records, away!.states, LIVE).typed]).toEqual([[], [7], [7]])
  })
})
