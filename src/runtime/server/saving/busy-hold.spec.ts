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
  const holds = docs.map((doc) => {
    const hold = createBusyHold<object>(doc, SERVER)
    typing.watch(doc, hold.held)
    return hold
  })
  return { docs, holds, typing }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('a text held on one of the linked servers', () => {
  test('takes back typing from a window on another server, and saves none of it', async () => {
    const { docs: [here, there], holds: [hold], typing } = linkedServers()
    there.getText('t').insert(0, 'Start')
    hold!.take({}, 'publishing')

    there.transact(() => there.getText('t').insert(5, ' typed'), by('b'))
    await new Promise(resolve => setTimeout(resolve))

    expect([heldFor(there), here.getText('t').toString(), there.getText('t').toString(), typing.typed(there)]).toEqual(['publishing', 'Start', 'Start', []])
  })

  test('left behind by a server that stopped, is released on another once its 30 seconds pass', async () => {
    vi.useFakeTimers()
    const stopped = new Y.Doc()
    createBusyHold<object>(stopped, SERVER).take({}, 'deleting')
    const loaded = new Y.Doc()
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(stopped))
    createBusyHold<object>(loaded, SERVER)

    await vi.advanceTimersByTimeAsync(29_999)
    const before = heldFor(loaded)
    await vi.advanceTimersByTimeAsync(1)

    expect([before, heldFor(loaded)]).toEqual(['deleting', undefined])
  })
})
