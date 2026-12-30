// Carries what a field's editor held when it was taken off the page, the keys held for it, its caret and whether it had the focus, to the next editor put on the same text in this tab within 2 s, holding the keys pressed meanwhile while no other field has the focus.
import { focusTaken } from './focus-keep'
import type { Caret } from './focus-keep'
import { holdKeys } from './held-keys'
import type { HeldKeys } from './held-keys'

const CARRIED_MS = 2000

interface Carried { keys: HeldKeys, caret: Caret, focused: boolean }

const carried = new Map<string, Carried>()

export function handOver(text: string, keys: readonly KeyboardEvent[], caret: Caret, focused: boolean) {
  carried.get(text)?.keys.stop()
  const left = { keys: holdKeys(() => !focusTaken(undefined), { limitMs: CARRIED_MS, throughShortcuts: true, after: keys }), caret, focused }
  carried.set(text, left)
  setTimeout(() => carried.get(text) === left && carried.delete(text), CARRIED_MS)
}

export function takeOver(text: string) {
  const left = carried.get(text)
  carried.delete(text)
  return left
}
