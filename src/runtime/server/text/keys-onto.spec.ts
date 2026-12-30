import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { texts } from '../../../../test/utils/ops-core'
import { keysOnto } from './keys-onto'

function roomOf(html: string) {
  const room = new Y.Doc({ gc: false })
  room.transact(() => texts.replace(room, html))
  return room
}

function ontoDeleting(room: Y.Doc, client: number, clock: number, len: number) {
  const ds = Y.createDeleteSet()
  ds.clients.set(client, [{ clock, len } as never])
  return Y.encodeSnapshot(Y.createSnapshot(ds, Y.decodeStateVector(Y.encodeStateVector(room))))
}

describe('keysOnto', () => {
  test('a text the keys were typed onto that deletes far past what the room holds of a client is not the room\'s, and is turned down at once', () => {
    const room = roomOf('<p>Start</p>')
    const started = performance.now()
    expect(keysOnto(room, ontoDeleting(room, 4242, 0, 2 ** 31), '<p>Start mine</p>', texts)).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
