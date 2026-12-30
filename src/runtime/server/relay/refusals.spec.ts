import { describe, expect, test } from 'vitest'
import { createRefusals } from './refusals'

describe('a window marked while a save as it is out', () => {
  test('stays refused when the API later could not confirm the same person, so a failed save takes it out as refused', () => {
    const refusals = createRefusals(() => {})
    const conn = {}
    refusals.whileSaving(conn, 'refused')
    refusals.whileSaving(conn, 'unconfirmed')

    expect(refusals.answered(conn, 503)).toBe('refused')
  })

  test('is taken out for the latest reason when it was not refused', () => {
    const refusals = createRefusals(() => {})
    const conn = {}
    refusals.whileSaving(conn, 'unconfirmed')

    expect([refusals.answered(conn, 503), refusals.answered(conn, 503)]).toEqual(['unconfirmed', undefined])
  })
})
