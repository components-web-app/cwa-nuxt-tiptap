import { describe, expect, test } from 'vitest'
import * as Y from 'yjs'
import { createFakeRedis } from './utils/fake-redis'
import { createFakeClock } from './utils/fake-clock'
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
    await first.ready
    typeInto(first.document, 'unsaved')
    first.leave()
    row = stored(['newer'])
    const next = rooms.seat(ROOM)
    await next.ready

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

  test('every connection to a room waits for its one load, the first connection\'s, and a direct one sees what it loaded', async () => {
    let finish = (_: Uint8Array) => {}
    const asked: unknown[] = []
    const rooms = createFakeRooms(createFakeRedis(), 'c', (_name, who) => {
      asked.push(who)
      return new Promise(resolve => finish = resolve)
    })
    const first = rooms.seat(ROOM, 'first')
    const second = rooms.seat(ROOM, 'second')
    const direct = rooms.open(ROOM)
    await new Promise(resolve => setTimeout(resolve, 0))
    finish(stored(['loaded']))
    await Promise.all([first.ready, second.ready])

    expect([asked, (await direct).document === first.document, first.document.getXmlFragment('default').toString()]).toEqual([['first'], true, '<paragraph>loaded</paragraph>'])
  })

  test('a room loaded while another server holds it waits for that server\'s state, up to 5 s with none', async () => {
    const redis = createFakeRedis()
    const clock = createFakeClock(redis)
    const [c, d] = [createFakeRooms(redis, 'c', () => stored(['held']), clock), createFakeRooms(redis, 'd', () => undefined, clock)]
    await c.seat(ROOM).ready
    redis.messages.hold()
    let opened = false
    const open = d.open(ROOM).then((direct) => {
      opened = true
      return direct
    })
    await clock.advance(1000)
    const early = opened
    redis.messages.release()
    await clock.advance(0)
    const late = opened

    expect([early, late, (await open).document.getXmlFragment('default').toString()]).toEqual([false, true, '<paragraph>held</paragraph>'])
  })

  test('a room whose load fails is unloaded, and every connection waiting on it fails', async () => {
    const rooms = createFakeRooms(createFakeRedis(), 'c', async () => {
      throw new Error('no state yet')
    })
    const seat = rooms.seat(ROOM, 'first')

    expect([await seat.ready.then(() => 'loaded', (error: Error) => error.message), rooms.docs.has(ROOM)]).toEqual(['no state yet', false])
  })
})
