import { describe, expect, test } from 'vitest'
import { runOwnerWorld } from './utils/owner-world'

const ONCE_BROKEN = [44, 46, 50, 69, 100, 104, 123, 191]
const RANGE = Array.from({ length: Number(process.env.OWNER_WORLD_SEEDS ?? 40) }, (_, at) => Number(process.env.OWNER_WORLD_FROM ?? 1) + at)
const SEEDS = process.env.OWNER_WORLD_SEEDS ? RANGE : [...RANGE, ...ONCE_BROKEN]

describe('the owner world', () => {
  test.each(SEEDS)('seed %i keeps every invariant: typing stored or shown, nothing twice, the state matching its HTML, removals sticking, every lock ending, outside writes surviving, terms rising, writes only as someone open or leaving, and one owner acting', async (seed) => {
    const { broken } = await runOwnerWorld(seed)

    expect(broken).toEqual([])
  }, 30_000)
})
