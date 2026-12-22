import { describe, expect, test } from 'vitest'
import { collaborationUrl } from './socket'

describe('the address a tab co-edits at', () => {
  test('is under the site\'s base URL, with or without its slashes', () => {
    expect(['/', '/sub/', '/sub', 'sub/', '/a/b/'].map(base => collaborationUrl({ protocol: 'http:', host: 'site.test' }, base))).toEqual([
      'ws://site.test/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/sub/_cwa/collaboration',
      'ws://site.test/a/b/_cwa/collaboration',
    ])
  })

  test('is secure when the page is', () => {
    expect(collaborationUrl({ protocol: 'https:', host: 'site.test:8443' }, '/sub/')).toBe('wss://site.test:8443/sub/_cwa/collaboration')
  })
})
