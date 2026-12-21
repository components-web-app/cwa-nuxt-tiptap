import { describe, expect, test } from 'vitest'
import { decodeUpdate, encodeUpdate, readSharedTextName, sharedTextName } from './shared-text'

describe('a shared text\'s name', () => {
  test('names one field of one resource, and nothing else is read as one', () => {
    expect(readSharedTextName(sharedTextName('/_api/component/html_contents/1', 'html'))).toEqual({ iri: '/_api/component/html_contents/1', field: 'html' })
    expect(['/_api/x#', '#html', '/_api/../x#html', 'x#html', '/_api/x#ht ml', '/_api/x#html#more'].map(readSharedTextName)).toEqual(Array(6).fill(undefined))
  })

  test('an update survives being written as text', () => {
    const update = Uint8Array.from([0, 1, 127, 128, 255])
    expect(decodeUpdate(encodeUpdate(update))).toEqual(update)
  })
})
