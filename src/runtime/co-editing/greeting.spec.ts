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
    held: vi.fn((words: Y.Doc) => ({ text: '', words })),
    clearUndo: vi.fn(),
    focused: () => false,
  }
  return { ports, typed, press: (key: string) => held ? held.push(key) : typed.push(key) }
}

describe('a window awaiting the owner\'s hello', () => {
  test('drops the keys an op\'s unlock gives up, as the conflict message holds them, but keeps the keys pressed after it and puts them in at the hello', () => {
    const { ports, typed, press } = editor()
    const greeting = awaitHello({ ports, ms: 20_000, unreachable: () => undefined })
    const join = {}
    greeting.built(join)
    press('before')
    greeting.ports.lockInput()
    greeting.ports.unlockInput(false)
    press('after')

    greeting.hello(join)

    expect(typed).toEqual(['after'])
  })
})
