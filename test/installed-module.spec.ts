import { describe, expect, test } from 'vitest'
import { moduleIsAtLeastAlpha } from './utils/installed-module'

describe('the installed @cwa/nuxt, which gates the specs of what a newer module added', () => {
  test.each([
    ['an older alpha is too old', { version: '2.0.0-alpha.88' }, false],
    ['the alpha asked for is new enough', { version: '2.0.0-alpha.89' }, true],
    ['a later alpha is new enough', { version: '2.0.0-alpha.120' }, true],
    ['a beta is new enough', { version: '2.0.0-beta.1' }, true],
    ['an edge release is new enough, though its version sorts lowest', { version: '0.0.0-29967387.d49a566' }, true],
  ])('%s', (_, module, newEnough) => {
    expect(moduleIsAtLeastAlpha(89, module)).toBe(newEnough)
  })
})
