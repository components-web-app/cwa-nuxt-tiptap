import { afterEach, describe, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { createCatchUp, REQUESTS } from './peer-catch-up'
import type { Bus } from './peer-catch-up'

function hub() {
  const subscribed = new Map<string, Set<(channel: string, message: string) => void>>()
  const sent: string[] = []
  const busFor = (delay = 0, down = false): Bus => ({
    async publish(channel, message) {
      if (down) {
        throw new Error('Connection is closed.')
      }
      sent.push(channel)
      subscribed.get(channel)?.forEach(handler => setTimeout(() => handler(channel, message), delay))
    },
    async listen(handler, channels) {
      channels.forEach(channel => subscribed.set(channel, (subscribed.get(channel) ?? new Set()).add(handler)))
    },
    async subscribers(channel) {
      if (down) {
        throw new Error('Connection is closed.')
      }
      return subscribed.get(channel)?.size ?? 0
    },
  })
  return { busFor, sent }
}

function text(words: string) {
  const doc = new Y.Doc()
  doc.getText('t').insert(0, words)
  return doc
}

function server(bus: Bus, id: string, doc: Y.Doc) {
  return createCatchUp(bus, id, name => name === 'text' ? doc : undefined, 'redis')
}

afterEach(() => vi.useRealTimers())

describe('a server asking the others what they hold of a text before it applies a change from outside', () => {
  test('takes in what every other server holds, with three servers', async () => {
    const { busFor } = hub()
    const [a, b, c] = [text('a'), text('b'), text('c')]
    const catchUp = server(busFor(), 'a', a)
    server(busFor(), 'b', b)
    server(busFor(), 'c', c)

    await catchUp('text', a)

    expect(a.getText('t').toString().split('').sort()).toEqual(['a', 'b', 'c'])
  })

  test('waits no longer than 2 s for a server slow to answer, and keeps what the others sent', async () => {
    vi.useFakeTimers()
    const { busFor } = hub()
    const [a, b, c] = [text('a'), text('b'), text('c')]
    const catchUp = server(busFor(), 'a', a)
    server(busFor(), 'b', b)
    server(busFor(3000), 'c', c)
    let done = false

    const waiting = catchUp('text', a).then(() => done = true)
    await vi.advanceTimersByTimeAsync(1999)
    const before = done
    await vi.advanceTimersByTimeAsync(1)
    await waiting

    expect([before, done, a.getText('t').toString().split('').sort()]).toEqual([false, true, ['a', 'b']])
  })

  test('waits for nothing when Redis is down', async () => {
    vi.useFakeTimers()
    const { busFor } = hub()
    const a = text('a')
    let done = false

    server(busFor(0, true), 'a', a)('text', a).then(() => done = true)
    await vi.advanceTimersByTimeAsync(0)

    expect(done).toBe(true)
  })

  test('never answers its own question, and waits for nobody when it is alone', async () => {
    vi.useFakeTimers()
    const { busFor, sent } = hub()
    const a = text('a')
    let done = false

    server(busFor(), 'a', a)('text', a).then(() => done = true)
    await vi.advanceTimersByTimeAsync(0)

    expect([done, sent.filter(channel => channel !== REQUESTS)]).toEqual([true, []])
  })

  test('tells a server that does not hold the text that it has nothing, so nobody waits for it', async () => {
    vi.useFakeTimers()
    const { busFor } = hub()
    const a = text('a')
    const catchUp = server(busFor(), 'a', a)
    createCatchUp(busFor(), 'b', () => undefined, 'redis')
    let done = false

    catchUp('text', a).then(() => done = true)
    await vi.advanceTimersByTimeAsync(10)

    expect(done).toBe(true)
  })
})
