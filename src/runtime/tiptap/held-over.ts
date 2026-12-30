// Carries what a field's editor held when it was taken off the page, the keys held for it, its caret and whether it had the focus, to the next editor put on the same text in this tab within 2 s, holding the keys pressed meanwhile, and from that editor's mount until it takes them: while its editor has the focus only if that editor asks, and otherwise until the person clicks, tabs or presses F6 away, so a focus the page moves meanwhile takes neither them, nor the moves and Escape, nor the focus.
import type { Caret } from './focus-keep'
import { holdKeys } from './held-keys'
import type { HeldKeys } from './held-keys'

const CARRIED_MS = 2000
const MOVES = ['Tab', 'F6']

interface Carried { keys: HeldKeys, caret: Caret, focused: () => boolean }

const carried = new Map<string, Carried & { moved: () => boolean }>()
let moves = 0
let watching = false

function countMove(event: Event) {
  ;(event.type === 'pointerdown' || MOVES.includes((event as KeyboardEvent).key)) && moves++
}

function movedSince() {
  if (!watching) {
    watching = true
    window.addEventListener('pointerdown', countMove, true)
    window.addEventListener('keydown', countMove, true)
  }
  const since = moves
  return () => moves > since
}

export function handOver(text: string, keys: readonly KeyboardEvent[], caret: Caret, focused: boolean) {
  carried.get(text)?.keys.stop()
  const moved = movedSince()
  const left = { keys: holdKeys(() => !moved(), { limitMs: CARRIED_MS, throughShortcuts: true, after: keys, shields: () => true }), caret, focused: () => focused && !moved(), moved }
  carried.set(text, left)
  setTimeout(() => carried.get(text) === left && carried.delete(text), CARRIED_MS)
}

export function takeOver(text: string, inEditor: () => boolean, holdsInEditor: () => boolean, onHeld: () => void): Carried | undefined {
  const left = carried.get(text)
  carried.delete(text)
  left?.keys.stop()
  return left && { ...left, keys: holdKeys(() => inEditor() ? holdsInEditor() : !left.moved(), { throughShortcuts: true, after: left.keys.held(), shields: () => !inEditor(), onHeld }) }
}
