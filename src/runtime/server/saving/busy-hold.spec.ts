import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createBusyHold } from './busy-hold'
import { createTyping } from './typing'
import { heldFor } from '../../co-editing/records'
import { createRecords, holdsOf, viewOf } from '../text/records'

const SERVER = { source: 'local' }
const by = (key: string) => ({ source: 'connection', connection: { context: { key } } })

const heldIn = (records: Y.Doc) => heldFor(viewOf(records, '/live'))

function linked(docs: readonly [Y.Doc, Y.Doc]) {
  docs.forEach((doc, at) => doc.on('update', (update: Uint8Array, origin: unknown) => {
    (origin as { source?: string })?.source !== 'redis' && Y.applyUpdate(docs[1 - at]!, update, { source: 'redis' })
  }))
}

function linkedServers() {
  const docs = [new Y.Doc(), new Y.Doc()] as const
  const records = [createRecords(), createRecords()] as const
  linked(docs)
  linked(records)
  const typing = createTyping<Y.Doc>()
  const freed = [0, 0]
  const holds = records.map((ofText, at) => {
    const hold = createBusyHold<object>(ofText, SERVER, { free: () => freed[at]!++ })
    typing.watch(docs[at]!)
    return hold
  })
  return { docs, records, holds, typing, freed }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a text held on one of the linked servers', () => {
  test('keeps typing from a window on another server', async () => {
    const { docs: [here, there], records: [, recordsThere], holds: [hold], typing } = linkedServers()
    there.getText('t').insert(0, 'Start')
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')

    there.transact(() => there.getText('t').insert(5, ' typed'), by('b'))
    await new Promise(resolve => setTimeout(resolve))

    expect([heldIn(recordsThere), here.getText('t').toString(), there.getText('t').toString(), typing.typed(there)]).toEqual(['publishing', 'Start typed', 'Start typed', ['b']])
  })

  test('once flushed on one server, saves on none until the hold ends, then frees each to save', () => {
    const { holds: [hold, other], freed } = linkedServers()
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')
    const before = [hold!.saves(), other!.saves()]

    hold!.flushed()
    const flushed = [hold!.saves(), other!.saves(), [...freed]]
    hold!.ask(window, false)

    expect([before, flushed, [hold!.saves(), other!.saves()], freed]).toEqual([[true, true], [false, false, [0, 0]], [true, true], [1, 1]])
  })

  test('a flush on one server marks only its own window\'s hold, so it never brings back a hold another window released that it had not heard of yet', () => {
    const records = [createRecords(), createRecords()] as const
    const [here, there] = records.map(ofText => createBusyHold<object>(ofText, SERVER))
    const sync = () => records.forEach((ofText, at) => Y.applyUpdate(records[1 - at]!, Y.encodeStateAsUpdate(ofText), { source: 'redis' }))
    const [adding, publishing] = [{}, {}]
    here!.ask(adding, 'adding')
    here!.take(adding, 'adding')
    there!.ask(publishing, 'publishing')
    there!.take(publishing, 'publishing')
    sync()

    here!.ask(adding, false)
    there!.flushed()
    sync()

    expect(records.map(ofText => [...holdsOf(ofText).values()].map(({ reason, flushed }) => [reason, flushed]))).toEqual([[['publishing', true]], [['publishing', true]]])
  })

  test('still taken on a linked server, is kept there and everywhere, also by a server that loads the text with it', async () => {
    const { records: [here, there], holds: [hold] } = linkedServers()
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')
    const loaded = createRecords()
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(here))
    loaded.on('update', (update: Uint8Array, origin: unknown) => origin !== 'linked' && Y.applyUpdate(here, update, { source: 'redis' }))
    here.on('update', (update: Uint8Array, origin: unknown) => (origin as { source?: string })?.source !== 'redis' && Y.applyUpdate(loaded, update, 'linked'))

    createBusyHold<object>(loaded, SERVER)

    expect([heldIn(here), heldIn(there), heldIn(loaded)]).toEqual(['publishing', 'publishing', 'publishing'])
  })
})
