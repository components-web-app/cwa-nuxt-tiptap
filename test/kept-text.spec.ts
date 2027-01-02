import { describe, expect, test } from 'vitest'
import { keptAsExpected } from './utils/kept-text'

describe('the owner world\'s check of the text a Keep mine gave', () => {
  test.each([
    ['the same text', '<p>w8 w9</p>', '<p>w8 w9</p>', true],
    ['a kept stretch moved right across the letters it ran into', '<p>w8 w9</p>', '<p>w w98</p>', true],
    ['a kept stretch moved left across the letters it ran into', '<p>x w9 w8</p>', '<p>x ww9 8</p>', true],
    ['a right move that stops part way through a word', '<p>w8 w9x</p>', '<p>w w98x</p>', false],
    ['a kept stretch moved left across the letters it ran into, the rest of their word after them', '<p>w9 w8x</p>', '<p>ww9 8x</p>', true],
    ['a left move that stops part way through a word', '<p>xw9 w8</p>', '<p>xww9 8</p>', false],
    ['a word moved across another with no letters run into', '<p>w8 w9 w10</p>', '<p>w8 w10 w9</p>', false],
    ['a stretch moved across two words', '<p>w1 w2 w3</p>', '<p> w3w1 w2</p>', false],
    ['a word at the other end of its paragraph', '<p>w1 w2 w9</p>', '<p>w9 w1 w2</p>', false],
    ['a word moved out of its mark', '<p>w1 <strong>w2</strong></p>', '<p>w1 w2</p>', false],
    ['plain letters swapped at the end of the text', 'ba', 'ab', false],
  ])('%s', (_, have, want, same) => {
    expect(keptAsExpected(have, want)).toBe(same)
  })
})
