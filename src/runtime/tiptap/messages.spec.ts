import { describe, expect, test } from 'vitest'
import { conflictMessage } from './messages'

describe('conflictMessage', () => {
  test.each([
    ['with why the text changed', { notice: 'Deleted by admin' }, 'This text was changed (Deleted by admin) before your last edits were saved.'],
    ['without why the text changed', {}, 'This text was changed before your last edits were saved.'],
  ])('a message that can keep the words says the text changed, %s', (_, conflict, expected) => {
    expect(conflictMessage(conflict)).toBe(expected)
  })

  test.each([
    ['with why the text changed', { notice: 'Deleted by admin', keepless: true }, 'This text was changed (Deleted by admin) before your last edits were saved. Some of your words can\'t go back in where you typed them. Copy them before you continue.'],
    ['without why the text changed', { keepless: true }, 'This text was changed before your last edits were saved. Some of your words can\'t go back in where you typed them. Copy them before you continue.'],
  ])('a message whose words can\'t go back in says the text changed, %s, then asks to copy them', (_, conflict, expected) => {
    expect(conflictMessage(conflict)).toBe(expected)
  })
})
