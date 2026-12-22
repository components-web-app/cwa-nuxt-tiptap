import { describe, expect, test, vi } from 'vitest'
import { createWaitingSaves, HOLD_MS } from './waiting-saves'

function setUp(stored = ['text-saved']) {
  vi.useFakeTimers()
  const saved: [string, string][] = []
  const dropped: string[] = []
  const waiting = createWaitingSaves<string, string>({
    save: (text, who) => saved.push([text, who]),
    drop: text => dropped.push(text),
    unsaved: text => !stored.includes(text),
  })
  return { waiting, saved, dropped }
}

describe('a save waiting for somebody to save as', () => {
  test('goes out at once as the next person to join that text', () => {
    const { waiting, saved } = setUp()
    waiting.wait('text-1')
    waiting.joined('text-2', 'b')
    waiting.joined('text-1', 'a')

    expect(saved).toEqual([['text-1', 'a']])
  })

  test('goes out only once', () => {
    const { waiting, saved } = setUp()
    waiting.wait('text-1')
    waiting.joined('text-1', 'a')
    waiting.joined('text-1', 'b')

    expect(saved).toEqual([['text-1', 'a']])
  })

  test('nobody joining a text with no save waiting saves anything', () => {
    const { waiting, saved } = setUp()
    waiting.joined('text-1', 'a')

    expect(saved).toEqual([])
  })

  test('is let go after ten minutes with nobody joining, and not saved later', () => {
    const { waiting, saved, dropped } = setUp()
    waiting.wait('text-1')
    vi.advanceTimersByTime(HOLD_MS - 1)
    expect(dropped).toEqual([])
    vi.advanceTimersByTime(1)
    waiting.joined('text-1', 'a')

    expect([HOLD_MS, dropped, saved]).toEqual([600_000, ['text-1'], []])
  })

  test('waiting again keeps the first ten minutes', () => {
    const { waiting, dropped } = setUp()
    waiting.wait('text-1')
    vi.advanceTimersByTime(HOLD_MS / 2)
    waiting.wait('text-1')
    vi.advanceTimersByTime(HOLD_MS / 2)

    expect(dropped).toEqual(['text-1'])
  })

  test('is not held for a text with nothing unsaved, which joining then never saves', () => {
    const { waiting, saved } = setUp()
    const held = [waiting.wait('text-saved'), waiting.wait('text-1')]
    waiting.joined('text-saved', 'a')

    expect([held, saved, waiting.size()]).toEqual([[false, true], [], 1])
  })

  test('is let go once nothing in the text is unsaved, as after a linked server saved it', () => {
    const stored: string[] = []
    const { waiting, saved, dropped } = setUp(stored)
    waiting.wait('text-1')
    stored.push('text-1')
    const held = waiting.wait('text-1')
    waiting.joined('text-1', 'a')
    vi.advanceTimersByTime(HOLD_MS)

    expect([held, saved, dropped, waiting.size()]).toEqual([false, [], [], 0])
  })

  test('is let go as soon as a change leaves nothing in the text unsaved, as when a linked server\'s save arrives', () => {
    const stored: string[] = []
    const { waiting, saved, dropped } = setUp(stored)
    waiting.wait('text-1')
    waiting.wait('text-2')
    waiting.changed('text-1')
    const before = [...dropped]
    stored.push('text-1', 'text-3')
    waiting.changed('text-1')
    waiting.changed('text-3')
    waiting.joined('text-1', 'a')

    expect([before, dropped, saved, waiting.size()]).toEqual([[], ['text-1'], [], 1])
  })

  test('a text unloaded is forgotten and never let go later', () => {
    const { waiting, dropped } = setUp()
    waiting.wait('text-1')
    waiting.forget('text-1')
    vi.advanceTimersByTime(HOLD_MS)

    expect([dropped, waiting.size()]).toEqual([[], 0])
  })
})
