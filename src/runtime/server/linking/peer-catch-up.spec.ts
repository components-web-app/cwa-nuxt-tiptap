import { afterEach, describe, expect, test, vi } from 'vitest'
import { Document } from '@hocuspocus/server'
import { createCatchUp, REQUESTS } from './peer-catch-up'
import type { Bus } from './peer-catch-up'
import { hub } from '../../../../test/utils/catch-up-bus'

function text(words: string, windows: number[] = []) {
  const doc = new Document('text')
  doc.getText('t').insert(0, words)
  windows.forEach(window => doc.awareness.states.set(window, {}))
  return doc
}

function server(bus: Bus, id: string, doc: Document) {
  return createCatchUp(bus, id, name => name === 'text' ? doc : undefined, 'redis')
}

afterEach(() => vi.useRealTimers())

describe('a server answering another\'s catch-up', () => {
  test('says which text it answered for, only for a text it holds and a request from another server', async () => {
    const { busFor } = hub()
    const [a, b] = [text('a'), text('b')]
    const answered = vi.fn()
    const catchUp = createCatchUp(busFor(), 'a', name => name === 'text' ? a : undefined, 'redis', 2000, answered)
    server(busFor(), 'b', b)
    const other = createCatchUp(busFor(), 'b2', () => undefined, 'redis')

    await catchUp('text', a)
    await other('unloaded', b)
    await createCatchUp(busFor(), 'b3', () => b, 'redis')('text', b)

    expect(answered.mock.calls).toEqual([['text']])
  })
})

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

  test('hears which windows every other server holds the text for, so it can ask those that typed', async () => {
    const { busFor } = hub()
    const [a, b, c] = [text('a', [1]), text('b', [2, 3]), text('c', [4])]
    const catchUp = server(busFor(), 'a', a)
    server(busFor(), 'b', b)
    server(busFor(), 'c', c)

    expect((await catchUp('text', a)).sort()).toEqual([2, 3, 4])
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

  test('tells a server that does not hold the text that it has nothing and no windows, so nobody waits for it', async () => {
    vi.useFakeTimers()
    const { busFor } = hub()
    const a = text('a')
    const catchUp = server(busFor(), 'a', a)
    createCatchUp(busFor(), 'b', () => undefined, 'redis')
    let windows: number[] | undefined

    catchUp('text', a).then(heard => windows = heard)
    await vi.advanceTimersByTimeAsync(10)

    expect(windows).toEqual([])
  })

  test('ignores a message it cannot read, and still takes in what the others hold', async () => {
    const { busFor } = hub()
    const [a, b] = [text('a'), text('b')]
    const bus = busFor()
    const catchUp = server(bus, 'a', a)
    server(busFor(5), 'b', b)
    for (const message of ['{', 'null', JSON.stringify({ from: 'c', nonce: 'c 1', name: 'text', vector: 'yAE=' })]) {
      await bus.publish(REQUESTS, message)
    }

    const asking = catchUp('text', a)
    await new Promise(resolve => setTimeout(resolve, 1))
    await bus.publish(`${REQUESTS}:a`, JSON.stringify({ nonce: 'a 1', update: 'yAE=' }))
    await asking

    expect(a.getText('t').toString().split('').sort()).toEqual(['a', 'b'])
  })
})
