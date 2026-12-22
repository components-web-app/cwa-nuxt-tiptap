import { describe, expect, test } from 'vitest'
import { decodeUpdate, encodeUpdate } from './encoded-update'

describe('an update written as text', () => {
  test('is base64, as states already stored were written', () => {
    expect(encodeUpdate(Uint8Array.from([0, 1, 127, 128, 255]))).toBe('AAF/gP8=')
  })

  test('reads back as the same bytes', () => {
    const update = Uint8Array.from([0, 1, 127, 128, 255, 62, 63])
    const decoded = decodeUpdate(encodeUpdate(update))
    expect([decoded, decoded.constructor]).toEqual([update, Uint8Array])
  })
})
