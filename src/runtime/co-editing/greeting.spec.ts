import { describe, expect, test, vi } from 'vitest'
import type * as Y from 'yjs'
import { awaitHello } from './greeting'

function editor() {
  const typed: string[] = []
  let held: string[] | undefined
  const ports = {
    lockInput: vi.fn(() => {
      held = []
    }),
    unlockInput: vi.fn((replay: boolean) => {
      replay && typed.push(...held ?? [])
      held = undefined
    }),
    held: vi.fn((words: Y.Doc) => ({ text: '', words, typed: false })),
    bare: (words: Y.Doc) => words,
    clearUndo: vi.fn(),
    focused: () => false,
  }
  return { ports, typed, press: (key: string) => held ? held.push(key) : typed.push(key) }
}

describe('a window awaiting the owner\'s hello', () => {
  test('drops the keys an op\'s unlock gives up, as the conflict message holds them, but keeps the keys pressed after it and puts them in at the hello', () => {
    const { ports, typed, press } = editor()
    const greeting = awaitHello({ ports, ms: 20_000, shownAfter: 2000, unreachable: () => undefined })
    const join = {}
    greeting.built(join)
    press('before')
    greeting.ports.lockInput()
    greeting.ports.unlockInput(false)
    press('after')

    greeting.hello(join)

    expect(typed).toEqual(['after'])
  })

  test('puts in no keys the session takes at the hello, and asks it once, for that unlock', () => {
    const { ports, typed, press } = editor()
    const takes = vi.fn((keys: boolean) => keys)
    const greeting = awaitHello({ ports, ms: 20_000, shownAfter: 2000, unreachable: () => undefined, takes })
    const join = {}
    greeting.built(join)
    press('held')

    greeting.hello(join)

    expect([typed, takes.mock.calls, ports.unlockInput.mock.calls]).toEqual([[], [[true]], [[false]]])
  })
})
