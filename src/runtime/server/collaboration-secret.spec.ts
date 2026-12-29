import { describe, expect, test } from 'vitest'
import { collaborationSecret, NO_SECRET } from './collaboration-secret'

describe('the secret co-editing needs', () => {
  test('is the setting as it is, at 32 characters or more', () => {
    expect([collaborationSecret('x'.repeat(32)), collaborationSecret(' a secret: of 32 characters, too ')]).toEqual(['x'.repeat(32), ' a secret: of 32 characters, too '])
  })

  test.each([
    ['unset', undefined],
    ['empty', ''],
    ['31 characters', 'x'.repeat(31)],
    ['a number', 1e40],
  ])('%s, is none', (_name, setting) => {
    expect(collaborationSecret(setting)).toBeUndefined()
  })

  test('missing is told naming the setting, the length it needs, and that it is text', () => {
    expect(NO_SECRET).toMatch(/NUXT_CWA_COLLABORATION_SECRET.*at least 32 characters.*not only digits/)
  })
})
