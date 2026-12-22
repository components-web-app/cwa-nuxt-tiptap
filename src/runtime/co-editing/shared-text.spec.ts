import { describe, expect, test } from 'vitest'
import { decodeUpdate, encodeUpdate, readSharedTextName, sharedTextName, siteTextName } from './shared-text'

describe('a shared text\'s name', () => {
  test('names one field of one resource on one site, and nothing else is read as one', () => {
    const iri = '/_api/component/html_contents/1'
    expect([
      readSharedTextName(siteTextName('site.test', sharedTextName(iri, 'html'))),
      readSharedTextName(siteTextName('127.0.0.1:4961', sharedTextName(iri, 'html'))),
      readSharedTextName(siteTextName('[::1]:3000', sharedTextName(iri, 'html'))),
    ]).toEqual([{ host: 'site.test', iri, field: 'html' }, { host: '127.0.0.1:4961', iri, field: 'html' }, { host: '[::1]:3000', iri, field: 'html' }])
    expect(['site.test/_api/x#', 'site.test#html', 'site.test/_api/../x#html', 'site.testx#html', 'site.test/_api/x#ht ml', 'site.test/_api/x#html#more', '/_api/x#html', 'a b/_api/x#html', 'site.test:port/_api/x#html'].map(readSharedTextName)).toEqual(Array(9).fill(undefined))
  })

  test('the same field on two sites is two texts', () => {
    const text = sharedTextName('/_api/component/html_contents/1', 'html')
    expect(siteTextName('demo-a.site.test', text)).not.toBe(siteTextName('demo-b.site.test', text))
  })

  test('an update survives being written as text', () => {
    const update = Uint8Array.from([0, 1, 127, 128, 255])
    expect(decodeUpdate(encodeUpdate(update))).toEqual(update)
  })
})
