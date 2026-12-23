import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createBusyHold } from './busy-hold'
import { createTyping } from './typing'
import { heldFor } from '../../co-editing/held'

const SERVER = { source: 'local' }
const by = (key: string) => ({ source: 'connection', connection: { context: { key } } })

function linkedServers() {
  const docs = [new Y.Doc(), new Y.Doc()] as const
  docs.forEach((doc, at) => doc.on('update', (update: Uint8Array, origin: unknown) => {
    (origin as { source?: string })?.source !== 'redis' && Y.applyUpdate(docs[1 - at]!, update, { source: 'redis' })
  }))
  const typing = createTyping<Y.Doc>()
  const freed = [0, 0]
  const holds = docs.map((doc, at) => {
    const hold = createBusyHold<object>(doc, SERVER, { free: () => freed[at]!++ })
    typing.watch(doc)
    return hold
  })
  return { docs, holds, typing, freed }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a text held on one of the linked servers', () => {
  test('keeps typing from a window on another server', async () => {
    const { docs: [here, there], holds: [hold], typing } = linkedServers()
    there.getText('t').insert(0, 'Start')
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')

    there.transact(() => there.getText('t').insert(5, ' typed'), by('b'))
    await new Promise(resolve => setTimeout(resolve))

    expect([heldFor(there), here.getText('t').toString(), there.getText('t').toString(), typing.typed(there)]).toEqual(['publishing', 'Start typed', 'Start typed', ['b']])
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

  test('left behind by a server that stopped, is released at once by the server that loads the text again', () => {
    const stopped = new Y.Doc()
    const window = {}
    const left = createBusyHold<object>(stopped, SERVER)
    left.ask(window, 'deleting')
    left.take(window, 'deleting')
    const loaded = new Y.Doc()
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(stopped))
    const before = heldFor(loaded)

    createBusyHold<object>(loaded, SERVER)

    expect([before, heldFor(loaded)]).toEqual(['deleting', undefined])
  })

  test('still taken on a linked server, is kept there and everywhere, though another server loads the text with it and releases what it loaded', async () => {
    const { docs: [here, there], holds: [hold] } = linkedServers()
    const window = {}
    hold!.ask(window, 'publishing')
    hold!.take(window, 'publishing')
    const loaded = new Y.Doc()
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(here))
    loaded.on('update', (update: Uint8Array, origin: unknown) => origin !== 'linked' && Y.applyUpdate(here, update, { source: 'redis' }))
    here.on('update', (update: Uint8Array, origin: unknown) => (origin as { source?: string })?.source !== 'redis' && Y.applyUpdate(loaded, update, 'linked'))

    createBusyHold<object>(loaded, SERVER)

    expect([heldFor(here), heldFor(there), heldFor(loaded)]).toEqual(['publishing', 'publishing', 'publishing'])
  })
})
