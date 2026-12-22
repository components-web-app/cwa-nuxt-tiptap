import { afterEach, describe, expect, test, vi } from 'vitest'
import { createStopping } from './stopping'

interface Text { name: string, unsaved: boolean }

function stopping() {
  const warned: string[][] = []
  const held: Text[] = []
  const { unloading, stop } = createStopping<Text>({ name: text => text.name, unsaved: text => text.unsaved })
  return { warned, held, unloading, stop: (destroy: () => Promise<void>) => stop(destroy, () => held, 1000, names => warned.push(names)) }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('stopping the site\'s Hocuspocus', () => {
  test('says nothing once every text was saved', async () => {
    const { warned, unloading, stop } = stopping()

    await stop(async () => unloading({ name: 'a', unsaved: false }))

    expect(warned).toEqual([])
  })

  test('names, once, each text let go with what was typed in it unsaved', async () => {
    const { warned, unloading, stop } = stopping()

    await stop(async () => {
      unloading({ name: 'a', unsaved: true })
      unloading({ name: 'b', unsaved: false })
      unloading({ name: 'c', unsaved: true })
    })

    expect(warned).toEqual([['a', 'c']])
  })

  test('gives up on a save that does not end in time, naming each text still held unsaved', async () => {
    vi.useFakeTimers()
    const { warned, held, unloading, stop } = stopping()
    held.push({ name: 'a', unsaved: true }, { name: 'b', unsaved: false })

    const stopped = stop(async () => {
      unloading({ name: 'c', unsaved: true })
      await new Promise(() => {})
    })
    await vi.advanceTimersByTimeAsync(999)
    expect(warned).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    await stopped

    expect(warned).toEqual([['c', 'a']])
  })

  test('leaves no timer behind once it has stopped in time', async () => {
    vi.useFakeTimers()
    const { stop } = stopping()

    await stop(async () => {})

    expect(vi.getTimerCount()).toBe(0)
  })
})
