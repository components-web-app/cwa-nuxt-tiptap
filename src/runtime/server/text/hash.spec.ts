import { describe, expect, test } from 'vitest'
import { hashText } from './hash'

describe('a text\'s hash', () => {
  test('is FNV-1a, so servers running different releases agree', () => {
    expect(['', 'a', 'foobar', '<p>Hello there</p>'].map(hashText)).toEqual([0x811C9DC5, 0xE40C292C, 0xBF9CF968, 0xBAD73682])
  })
})
