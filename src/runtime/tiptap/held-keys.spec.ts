// @vitest-environment happy-dom
import { expect, test } from 'vitest'
import type { EditorView } from '@tiptap/pm/view'
import { holdKeys } from './held-keys'

function press(key: string) {
  const event = new KeyboardEvent('keydown', { key, cancelable: true })
  window.dispatchEvent(event)
  return event
}

test('a site\'s extension that fails on a held key never leaves the editor without its keys', () => {
  const keys = holdKeys(() => true)
  const view = { someProp: () => {
    throw new Error('a site\'s mistake')
  } } as unknown as EditorView

  expect(press('x').defaultPrevented).toBe(true)
  expect(() => keys.typeInto(view)).toThrow('a site\'s mistake')

  expect(press('y').defaultPrevented).toBe(false)
})
