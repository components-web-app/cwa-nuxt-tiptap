import { Extension } from '@tiptap/core'
import { describe, expect, test } from 'vitest'
import { mergeConfigs } from './config'

const named = (name: string) => Extension.create({ name })

describe('mergeConfigs', () => {
  test('keeps every layer\'s extensions, a theme\'s before the app\'s', () => {
    expect(mergeConfigs([{ extensions: [named('theme')] }, {}, { extensions: [named('app')] }]).extensions.map(({ name }) => name)).toEqual(['theme', 'app'])
  })

  test('the app\'s toStoredHtml is used over a theme\'s, and a theme\'s when the app has none', () => {
    const theme = { toStoredHtml: () => 'theme' }

    expect([mergeConfigs([theme, { toStoredHtml: () => 'app' }]).toStoredHtml(''), mergeConfigs([theme, {}]).toStoredHtml('')]).toEqual(['app', 'theme'])
  })

  test('with no config, adds nothing and stores the HTML as it is', () => {
    const { extensions, toStoredHtml } = mergeConfigs([])

    expect([extensions, toStoredHtml('<p>Hello</p>')]).toEqual([[], '<p>Hello</p>'])
  })
})
