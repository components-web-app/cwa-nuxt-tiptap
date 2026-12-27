import { describe, expect, test } from 'vitest'
import { staleRow } from './stale-row'

const hash = (html: string | null) => `#${html}`
const row = { forVersion: 5, htmlHash: '#<p>A</p>' }

describe('the load rule\'s test of a row', () => {
  test('a row written for the component\'s version and its stored HTML is current', () => {
    expect(staleRow(row, { version: 5, html: '<p>A</p>' }, hash)).toBe(false)
  })

  test('a row written for another version of the component is stale', () => {
    expect(staleRow(row, { version: 6, html: '<p>A</p>' }, hash)).toBe(true)
  })

  test('a row whose hash isn\'t the stored HTML\'s is stale, as a live version\'s older row is after a publish', () => {
    expect(staleRow(row, { version: 5, html: '<p>B</p>' }, hash)).toBe(true)
  })

  test('a row with no version recorded is stale', () => {
    expect(staleRow({ ...row, forVersion: null }, { version: 5, html: '<p>A</p>' }, hash)).toBe(true)
  })
})
