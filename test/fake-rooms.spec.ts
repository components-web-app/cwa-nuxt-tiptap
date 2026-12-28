import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from './utils/fake-redis'
import { createFakeRooms } from './utils/fake-rooms'
import { typeInto } from './utils/owner-site'

const ROOM = 'example.com/_api/component/html_contents/1#html@0'

function stored(words: string[]) {
  const doc = new Y.Doc()
  words.forEach(word => typeInto(doc, word))
  return Y.encodeStateAsUpdate(doc)
}

describe('the fake Hocuspocus rooms', () => {
  test('a room whose last window leaves is unloaded, and the next window loads it again from the row, never the copy it had', async () => {
    let row = stored(['saved'])
    const rooms = createFakeRooms(createFakeRedis(), 'c', () => row)
    const first = rooms.seat(ROOM)
    typeInto(first.document, 'unsaved')
    first.leave()
    row = stored(['newer'])
    const next = rooms.seat(ROOM)

    expect([next.document === first.document, next.document.getXmlFragment('default').toString()]).toEqual([false, '<paragraph>newer</paragraph>'])
  })

  test('a room stays loaded while any window or direct connection still holds it, and is unloaded once none does', async () => {
    const rooms = createFakeRooms(createFakeRedis(), 'c', () => undefined)
    const one = rooms.seat(ROOM)
    const other = rooms.seat(ROOM)
    const direct = await rooms.open(ROOM)
    one.leave()
    one.leave()
    other.leave()
    const held = rooms.docs.get(ROOM)
    await direct.disconnect()

    expect([held === one.document, rooms.docs.has(ROOM)]).toEqual([true, false])
  })

  test('an unloaded room no longer shares its changes with the other servers', async () => {
    const redis = createFakeRedis()
    const [c, d] = [createFakeRooms(redis, 'c', () => undefined), createFakeRooms(redis, 'd', () => undefined)]
    const there = d.seat(ROOM)
    const gone = c.seat(ROOM)
    await new Promise(resolve => setTimeout(resolve, 0))
    gone.leave()
    typeInto(gone.document, 'late')
    await new Promise(resolve => setTimeout(resolve, 0))

    expect(there.document.getXmlFragment('default').toString()).toBe('')
  })
})
